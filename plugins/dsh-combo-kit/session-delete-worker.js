import { parentPort } from "node:worker_threads";
import zlib from "node:zlib";
// src/server/services/log/zstd-frames.ts
const MAGIC = [
	40,
	181,
	47,
	253
];
/** magic(4) + Frame_Header_Descriptor(1) 之后第一个字节的偏移。 */
const AFTER_DESCRIPTOR = 5;
const BLOCK_HEADER_BYTES = 3;
const BLOCK_LAST = 1;
const BLOCK_TYPE_SHIFT = 1;
const BLOCK_SIZE_SHIFT = 3;
const BLOCK_SIZE_MASK = 2097151;
const BLOCK_RAW = 0;
const BLOCK_RLE = 1;
const BLOCK_COMRESSED = 2;
/** RFC 8878 表 3 的帧头描述符位段：1-0 字典 ID、2 校验和、5 单段、7-6 FCS 尺寸。 */
const DESC_DID_FLAG = 3;
const DESC_CHECKSUM_SHIFT = 2;
const DESC_SINGLE_SHIFT = 5;
const DESC_FCS_SHIFT = 6;
/** 规范（RFC 8878 表 4）里 3 是 **Reserved**，不是"未压缩块"：见到就抛，别照 Raw 吞块体。 */
const BLOCK_RESERVED = 3;
/** descriptor 各字段的取值 → 字段字节数（zstd 帧头的两张尺寸表）。 */
const DID_SIZES = [
	0,
	1,
	2,
	4
];
const FCS_SIZES_SINGLE = [
	1,
	2,
	4,
	8
];
const FCS_SIZES_MULTI = [
	0,
	2,
	4,
	8
];
/** RFC 8878：Content_Checksum_flag 为 1 时，末块之后固定跟 4 字节 XXH32 校验和。 */
const FRAME_TAIL_BYTES = 4;
function isMagicAt(raw, at) {
	return MAGIC.every((byte, i) => raw[at + i] === byte);
}
function readUint24LE(raw, at) {
	const b0 = raw[at];
	const b1 = raw[at + 1];
	const b2 = raw[at + 2];
	if (b0 === void 0 || b1 === void 0 || b2 === void 0) return void 0;
	return b0 | b1 << 8 | b2 << 16;
}
/** 按 RFC 8878 bit 2（`Content_Checksum_flag`）确定性地跳过 4 字节校验和，不靠猜测：
*  有校验位时不足 4 字节直接抛（前缀容忍模式据此丢掉残缺尾帧）；无校验位时不吞尾字节（脏尾失败关闭）。 */
function consumeFrameTail(raw, at, frameStart, hasChecksum) {
	if (!hasChecksum) return at;
	const afterTail = at + FRAME_TAIL_BYTES;
	if (afterTail > raw.length) throw new Error(`zstd 帧校验和被截断：帧起于 ${frameStart}，末块止于 ${at}（文件长 ${raw.length}）`);
	return afterTail;
}
/**
* 惰性生成 `raw` 的帧区间（供只需头几帧或早停的调用方按需消费，不预先扫完后续数千帧）。
* @throws 起始处不是 magic、或某帧算到的末位既不是下一帧帧头也不是 EOF——**一律抛**，绝不"尽力往下解"（半截压缩体解出的东西不可信）。
* `tolerateTruncatedTail` 只给**前缀读**：尾巴切在帧中间不算损坏，停止并结束；默认仍严格，读整本时截断必须抛。
*/
function* iterFrameRanges(raw, options = {}) {
	let at = 0;
	let count = 0;
	while (at < raw.length) {
		let end;
		try {
			if (!isMagicAt(raw, at)) throw new Error(`zstd 帧头缺席：偏移 ${at} 处不是 magic（前面第 ${count} 帧的边界算歪了？）`);
			const descriptor = raw[at + 4];
			if (descriptor === void 0) throw new Error(`zstd 帧头不完整：偏移 ${at} 之后不足 ${AFTER_DESCRIPTOR} 字节`);
			const didFlag = descriptor & DESC_DID_FLAG;
			const hasChecksum = (descriptor >> DESC_CHECKSUM_SHIFT & 1) === 1;
			const singleSegment = descriptor >> DESC_SINGLE_SHIFT & 1;
			const fcsFlag = descriptor >> DESC_FCS_SHIFT & 3;
			let cursor = at + AFTER_DESCRIPTOR;
			if (!singleSegment) cursor += 1;
			cursor += DID_SIZES[didFlag];
			cursor += (singleSegment ? FCS_SIZES_SINGLE : FCS_SIZES_MULTI)[fcsFlag];
			for (;;) {
				const blockHeader = readUint24LE(raw, cursor);
				cursor += BLOCK_HEADER_BYTES;
				if (blockHeader === void 0 || cursor > raw.length) throw new Error(`zstd 块头越界：帧起于 ${at}，读到偏移 ${cursor}（文件长 ${raw.length}）`);
				const blockType = blockHeader >> BLOCK_TYPE_SHIFT & 3;
				const blockSize = blockHeader >> BLOCK_SIZE_SHIFT & BLOCK_SIZE_MASK;
				if (blockType === BLOCK_RESERVED) throw new Error(`zstd 保留块类型：帧起于 ${at}，偏移 ${cursor - BLOCK_HEADER_BYTES} 的块头 type=3（规范 Reserved，对面解不开）`);
				if (blockType === BLOCK_RAW || blockType === BLOCK_COMRESSED) cursor += blockSize;
				else if (blockType === BLOCK_RLE) cursor += 1;
				if (blockHeader & BLOCK_LAST) break;
			}
			cursor = consumeFrameTail(raw, cursor, at, hasChecksum);
			if (cursor !== raw.length && !isMagicAt(raw, cursor)) throw new Error(`zstd 帧边界算歪了：帧起于 ${at}，算到 ${cursor}，那里既不是下一帧帧头也不是 EOF`);
			end = cursor;
		} catch (error) {
			if (options.tolerateTruncatedTail === true) return;
			throw error;
		}
		count += 1;
		yield {
			start: at,
			end
		};
		at = end;
	}
}
// src/server/services/log/session-log.ts
/**
* 会话日志（`session.vN.jsonl.zstd`）的**逐帧读法**：帧边界交给 `zstd-frames.ts`，这一层只解码。
* **必须逐帧**：整条日志没有宿主上限，明文不能整本驻留；帧边界不保证落在行边界，下一行的余量按**字节**跨帧带走，
* 写一半的尾巴跳过并计数。策略（哪些 `type` 算正文、截断多少）不在这里，住 `src/server/services/trash/detail-fold.ts`。
*/
const NEWLINE = 10;
const BACKSLASH_U = Buffer.from("\\u", "utf8");
const BACKSLASH_SLASH = Buffer.from("\\/", "utf8");
function createRecordFeeder(onRecord) {
	const stats = {
		frames: 0,
		records: 0,
		unparsedLines: 0,
		truncatedTailBytes: 0
	};
	let stopped = false;
	return {
		stats,
		isStopped: () => stopped,
		feed: (line) => {
			if (line === "") return;
			let parsed;
			try {
				parsed = JSON.parse(line);
			} catch {
				stats.unparsedLines += 1;
				return;
			}
			stats.records += 1;
			if (onRecord(parsed !== null && typeof parsed === "object" ? parsed : {}) === false) stopped = true;
		}
	};
}
function lineMatchesFilter(buf, start, end, needles) {
	if (end <= start) return false;
	const slice = start === 0 && end === buf.length ? buf : buf.subarray(start, end);
	return needles.some((needle) => slice.includes(needle)) || slice.includes(BACKSLASH_U) || slice.includes(BACKSLASH_SLASH);
}
/**
* 逐帧走一遍日志，每条记录交给回调。回调返回 `false` = **提前停机**；停机后 `stats` 只是停机前那部分，别拿来做全量对账。
* `tolerateTruncatedTail` 只给**前缀读**用（尾巴切在帧中间时丢掉不完整的那一帧）；读整本的调用方不传——截断必须响亮失败。
*
* **必须逐帧解压**：`zstdDecompressSync` 对拼接的多帧只回第一帧且不报错（Node 26.4 实测），
* 所以这里不按「相邻帧拼一批一次解」做优化——那条路会静默少读数据。
*/
function walkSessionLog(raw, onRecord, options = {}) {
	const { stats, feed, isStopped } = createRecordFeeder(onRecord);
	const halted = () => isStopped() || options.shouldStop?.() === true;
	const maxDecompressed = options.maxDecompressedBytes ?? 268435456;
	const lineFilter = options.lineContains;
	const lineContains = lineFilter === void 0 ? void 0 : Buffer.isBuffer(lineFilter) ? [lineFilter] : lineFilter;
	let decompressedTotal = 0;
	/** 上几帧没闭合的那一行片段。只保留小余量副本（不拿 `subarray` 钉住整块多 MB 解压帧），避免 O(K^2) 拼接与 GC 滞留。 */
	let carryChunks = [];
	let carryLength = 0;
	for (const { start, end } of iterFrameRanges(raw, options)) {
		if (halted()) break;
		stats.frames += 1;
		const remainingBudget = maxDecompressed - decompressedTotal;
		if (remainingBudget <= 0) throw new Error(`回收站日志第 ${stats.frames} 帧解压超过上限（${maxDecompressed} 字节）`);
		let plain;
		try {
			plain = zlib.zstdDecompressSync(raw.subarray(start, end), { maxOutputLength: remainingBudget });
		} catch (error) {
			throw new Error(`回收站日志第 ${stats.frames} 帧解压失败：${String(error)}`, { cause: error });
		}
		decompressedTotal += plain.length;
		if (decompressedTotal > maxDecompressed) throw new Error(`回收站日志第 ${stats.frames} 帧解压超过上限（${maxDecompressed} 字节）`);
		const firstNewline = plain.indexOf(NEWLINE);
		if (firstNewline === -1) {
			if (plain.length > 0) {
				carryChunks.push(plain);
				carryLength += plain.length;
			}
			continue;
		}
		const lastNewline = plain.lastIndexOf(NEWLINE);
		if (carryLength > 0) {
			carryChunks.push(plain.subarray(0, firstNewline));
			const bridged = Buffer.concat(carryChunks, carryLength + firstNewline);
			carryChunks = [];
			carryLength = 0;
			if (lineContains === void 0 || lineMatchesFilter(bridged, 0, bridged.length, lineContains)) feed(bridged.toString("utf8"));
		} else if (firstNewline > 0) {
			if (lineContains === void 0 || lineMatchesFilter(plain, 0, firstNewline, lineContains)) feed(plain.toString("utf8", 0, firstNewline));
		}
		let pos = firstNewline + 1;
		while (pos <= lastNewline && !halted()) {
			const nextNewline = plain.indexOf(NEWLINE, pos);
			const lineEnd = nextNewline === -1 ? lastNewline : nextNewline;
			if (lineEnd > pos) {
				if (lineContains === void 0 || lineMatchesFilter(plain, pos, lineEnd, lineContains)) feed(plain.toString("utf8", pos, lineEnd));
			}
			pos = lineEnd + 1;
		}
		if (lastNewline + 1 < plain.length) {
			const tail = Buffer.from(plain.subarray(lastNewline + 1));
			carryChunks = [tail];
			carryLength = tail.length;
		}
	}
	stats.truncatedTailBytes = carryLength;
	if (carryLength > 0 && !halted()) {
		const [only] = carryChunks;
		const tail = carryChunks.length === 1 && only !== void 0 ? only : Buffer.concat(carryChunks, carryLength);
		if (lineContains === void 0 || lineMatchesFilter(tail, 0, tail.length, lineContains)) feed(tail.toString("utf8"));
	}
	return stats;
}
// src/server/services/trash/search-text.ts
function isHighSurrogate(code) {
	return code >= 55296 && code <= 56319;
}
function isLowSurrogate(code) {
	return code >= 56320 && code <= 57343;
}
function splitsSurrogatePair(text, start, end) {
	if (start > 0 && isHighSurrogate(text.charCodeAt(start - 1)) && isLowSurrogate(text.charCodeAt(start))) return true;
	if (end < text.length && isHighSurrogate(text.charCodeAt(end - 1)) && isLowSurrogate(text.charCodeAt(end))) return true;
	return false;
}
function slowFirstOrAllRanges(text, needle, haystack, firstOnly) {
	if (haystack.indexOf(needle) < 0) return [];
	const unitStart = [];
	const unitEnd = [];
	const parts = [];
	let origPos = 0;
	for (const cp of text) {
		const nextOrig = origPos + cp.length;
		const lowered = cp.toLowerCase();
		parts.push(lowered);
		for (let i = 0; i < lowered.length; i += 1) {
			unitStart.push(origPos);
			unitEnd.push(nextOrig);
		}
		origPos = nextOrig;
	}
	const mappedHaystack = haystack.length === unitStart.length ? haystack : parts.join("");
	const ranges = [];
	let from = 0;
	for (;;) {
		const at = mappedHaystack.indexOf(needle, from);
		if (at < 0) return ranges;
		const endAt = at + needle.length - 1;
		const startOffset = unitStart[at];
		const endOffset = unitEnd[endAt];
		const startsAtBoundary = at === 0 || startOffset !== unitStart[at - 1];
		const endsAtBoundary = endAt + 1 === mappedHaystack.length || unitStart[endAt + 1] !== unitStart[endAt];
		if (startsAtBoundary && endsAtBoundary && startOffset !== void 0 && endOffset !== void 0) {
			ranges.push([startOffset, endOffset]);
			if (firstOnly) return ranges;
			from = at + needle.length;
		} else from = at + 1;
	}
}
/** 找第一处命中（O(1) 提前结束，不扫描全串）；无命中回 `undefined`。 */
function findFirstRange(text, query) {
	const needle = query.toLowerCase();
	if (needle === "") return void 0;
	const haystack = text.toLowerCase();
	if (haystack.length === text.length) {
		let from = 0;
		for (;;) {
			const at = haystack.indexOf(needle, from);
			if (at < 0) return void 0;
			const end = at + needle.length;
			if (splitsSurrogatePair(text, at, end)) {
				from = at + 1;
				continue;
			}
			return [at, end];
		}
	}
	return slowFirstOrAllRanges(text, needle, haystack, true)[0];
}
/** 在 `text` 里找 `query` 的全部出现（大小写不敏感、字面、不重叠），按出现序。 */
function findRanges(text, query) {
	const needle = query.toLowerCase();
	if (needle === "") return [];
	const haystack = text.toLowerCase();
	if (haystack.length === text.length) {
		const ranges = [];
		let from = 0;
		for (;;) {
			const at = haystack.indexOf(needle, from);
			if (at < 0) return ranges;
			const end = at + needle.length;
			if (splitsSurrogatePair(text, at, end)) {
				from = at + 1;
				continue;
			}
			ranges.push([at, end]);
			from = end;
		}
	}
	return slowFirstOrAllRanges(text, needle, haystack, false);
}
function takeCodePointsFromStart(s, count) {
	if (count <= 0) return {
		text: "",
		truncated: s.length > 0
	};
	let end = 0;
	let taken = 0;
	for (const cp of s) {
		if (taken >= count) return {
			text: s.slice(0, end),
			truncated: true
		};
		end += cp.length;
		taken += 1;
	}
	return {
		text: s,
		truncated: false
	};
}
function takeCodePointsFromEnd(s, count) {
	if (count <= 0) return {
		text: "",
		truncated: s.length > 0
	};
	let rawStart = Math.max(0, s.length - count * 2 - 2);
	if (rawStart > 0 && s.charCodeAt(rawStart) >= 56320 && s.charCodeAt(rawStart) <= 57343) rawStart += 1;
	const tail = Array.from(s.slice(rawStart));
	if (tail.length <= count) return {
		text: s.slice(rawStart),
		truncated: rawStart > 0
	};
	return {
		text: tail.slice(-count).join(""),
		truncated: true
	};
}
/**
* 码点窗口切片：以给定首处命中（或无命中）为中心，前后各留 `before` / `after` 个码点。
*/
function sliceAroundFirst(text, first, before, after) {
	const safeBefore = Math.max(0, before);
	const safeAfter = Math.max(0, after);
	if (first === void 0) {
		const head = takeCodePointsFromStart(text, safeBefore + safeAfter);
		return {
			core: head.text,
			headTruncated: false,
			tailTruncated: head.truncated
		};
	}
	const prefix = takeCodePointsFromEnd(text.slice(0, first[0]), safeBefore);
	const match = text.slice(first[0], first[1]);
	const suffix = takeCodePointsFromStart(text.slice(first[1]), safeAfter);
	return {
		core: `${prefix.text}${match}${suffix.text}`,
		headTruncated: prefix.truncated,
		tailTruncated: suffix.truncated
	};
}
/** 以命为中心开窗，两端**不补省略号**（命中消息用：省略号会被误读成正文本身有截断标记）。 */
function windowOf(text, query, before, after) {
	const { core, headTruncated, tailTruncated } = sliceAroundFirst(text, findFirstRange(text, query), before, after);
	return {
		text: core,
		ranges: findRanges(core, query),
		truncated: headTruncated || tailTruncated
	};
}
/** 摘要：给定已定位的首处命中 {@link SearchRange}（避免在整条长消息上重跑第二遍 `findFirstRange`）。 */
function snippetOfFirst(text, query, first, before, after) {
	const { core, headTruncated, tailTruncated } = sliceAroundFirst(text, first, before, after);
	const coreRanges = findRanges(core, query);
	const head = headTruncated ? "…" : "";
	const tail = tailTruncated ? "…" : "";
	const offset = head.length;
	const ranges = offset === 0 ? coreRanges : coreRanges.map(([start, end]) => [start + offset, end + offset]);
	return {
		text: `${head}${core}${tail}`,
		ranges,
		truncated: headTruncated || tailTruncated
	};
}
/** 摘要：与 {@link windowOf} 同一刀，但两端被切时补 `…`；区间先在正文核心上算出再按前缀长度平移，不误高亮合成省略号。 */
function snippetOf(text, query, before, after) {
	return snippetOfFirst(text, query, findFirstRange(text, query), before, after);
}
function contentText(content) {
	if (!Array.isArray(content)) return "";
	let out = "";
	let hasPart = false;
	for (const raw of content) {
		if (raw === null || typeof raw !== "object") continue;
		const part = raw;
		if (part.type !== "text" || typeof part.text !== "string") continue;
		out = hasPart ? `${out}\n${part.text}` : part.text;
		hasPart = true;
	}
	return out.trim();
}
/** 宿主把命令行当用户输入气泡展示的命令（目前仅 `/goal`）：`args` 就是提问本身，宿主不会再写一条 `user/message`。
*  `/plan <message>` 的正文由宿主另行写入 `user/message`（source.kind user），命令行本身只是模式开关——若也立用户块，
*  提问目录与检索会一句提问出两条。其余内置命令只是控制行。 */
const USER_PROMPT_COMMANDS = /* @__PURE__ */ new Set(["goal"]);
/**
* `command/run` 里用户敲的提问命令行：`args` 是宿主 `parseCommand` 的 verbatim rawInput（已含分隔空白），
* 与宿主命令输入视图同一拼法。只收 `source.kind === 'user'` 且属于提问类命令，其余返回空串。
*/
function userPromptCommandText(data) {
	if (typeof data !== "object" || data === null) return "";
	const record = data;
	const source = record.source;
	if (typeof source !== "object" || source === null) return "";
	if (source.kind !== "user") return "";
	const name = record.name;
	if (typeof name !== "string" || !USER_PROMPT_COMMANDS.has(name)) return "";
	const args = typeof record.args === "string" ? record.args.trimEnd() : "";
	return `/${name}${args === "" || /^\s/.test(args) ? "" : " "}${args}`;
}
// src/server/services/trash/search-corpus.ts
/**
* 检索语料的**抽取器**：把一条会话的日志记录流式折成「参与检索的消息」。
*
* 三个口径：
* ① **只收用户与助手文字**（含用户敲的斜杠命令行）。注入上下文、思考、工具调用 / 结果、系统消息、压缩摘要都不进——它们不是用户找会话时的记忆锚点，
*    而且工具结果动辄几十 KB，收进来只会让扫描变慢、命中变噪声。判据与 `src/server/services/trash/detail-fold.ts` 的建块规则同源，但这里**不建块**。
* ② **流式、不落地**：调用方把每条记录喂进来，命中与否当场判定；这里从不保存整本消息数组。长日志靠调用方设的字符预算兜住
*    （压缩 32 MiB 的日志能解出几百 MB 文本，预算超了就整条判 `too-large`，不截断后假装搜全了）。
* ③ **空正文不占序号**：序号是「第几条可检索消息」，预览按它寻址；把空消息也算进去会让序号与实际可搜内容错位。
*/
/** 从 `assistant/message` 的 `message.content[]` 里取文字段：与详情共用同一份 `contentText`。 */
function assistantText(data) {
	if (typeof data !== "object" || data === null) return "";
	const message = data.message;
	if (typeof message !== "object" || message === null) return "";
	return contentText(message.content);
}
/** `user/message` 里只有 `source.kind === 'user'` 才算用户原话；其余（注入、工具回填等）一律不是。 */
function userText(data) {
	if (typeof data !== "object" || data === null) return "";
	const record = data;
	const source = record.source;
	if (typeof source !== "object" || source === null) return "";
	if (source.kind !== "user") return "";
	return contentText(record.content);
}
/**
* 造一个抽取器。`onMessage` 返回 `false` 表示调用方「够了、不再收命中」（例如本页命中数已满）——
* 它只停**收集**，不停**计账**：后续消息继续计字符，`finish()` 仍按整条会话报 `ok / too-large`。
* 这样预算闸属于会话、分页属于传输，任何页都不会出现「先给了命中、后来又说没搜完」的半截结论。
*/
function createMessageExtractor(onMessage, budget) {
	let count = 0;
	let chars = 0;
	let overflowed = false;
	let stopped = false;
	const emit = (role, time, text) => {
		if (overflowed || text === "") return;
		if (chars + text.length > budget.maxChars) {
			overflowed = true;
			return;
		}
		chars += text.length;
		if (stopped) return;
		const message = {
			index: count,
			role,
			time,
			text
		};
		count += 1;
		if (onMessage(message) === false) stopped = true;
	};
	return {
		feed(record) {
			if (overflowed) return;
			const time = typeof record.time === "number" ? record.time : 0;
			switch (record.type) {
				case "user/message":
					emit("user", time, userText(record.data));
					return;
				case "command/run":
					emit("user", time, userPromptCommandText(record.data));
					return;
				case "assistant/message":
					emit("assistant", time, assistantText(record.data));
					return;
				case void 0:
				default: return;
			}
		},
		isExhausted() {
			return overflowed;
		},
		finish() {
			return overflowed ? {
				ok: false,
				kind: "too-large"
			} : {
				ok: true,
				count,
				chars
			};
		}
	};
}
// src/server/services/search/scan.ts
/**
* 日志和事件流共用命中构造，线程池不可用时主线程调用同一份实现，保证预算、命中与翻页判据一致。
* 单任务超时、崩溃或克隆失败时禁止同步重跑，避免把同一故障带到主线程（ADR-0128）。
*/
/** 单条会话解压后正文的上限（8M UTF-16 码元）。 */
const SEARCH_MAX_TEXT_CHARS = 8e6;
/** 正文命中摘录的开窗宽度（字符）：回收站与归档、worker 与主线程共用这一份。 */
const BODY_SNIPPET = {
	before: 60,
	after: 90
};
/** 热路径字节过滤针：只解码/JSON.parse 可能为 `user/message`、`assistant/message` 或 `command/run` 的行。 */
const MESSAGE_LINE_NEEDLES = [Buffer.from("/message\"", "utf8"), Buffer.from("command/run\"", "utf8")];
/** 命中构造只写一份：日志任务与事件任务都从这里拿抽取器与命中数组。 */
function createCollector(task) {
	const hits = [];
	let lastHitIndex = -1;
	let more = false;
	return {
		hits,
		extractor: createMessageExtractor((message) => {
			if (message.index <= task.afterMessageIndex) return;
			const first = findFirstRange(message.text, task.query);
			if (first === void 0) return;
			if (task.limit <= 0 || hits.length >= task.limit) {
				more = true;
				return false;
			}
			const snippet = snippetOfFirst(message.text, task.query, first, BODY_SNIPPET.before, BODY_SNIPPET.after);
			lastHitIndex = message.index;
			hits.push({
				rowId: task.rowId,
				groupId: task.groupId,
				kind: "body",
				role: message.role,
				time: message.time,
				messageIndex: message.index,
				snippet: snippet.text,
				ranges: snippet.ranges,
				isChild: task.rowId !== task.groupId
			});
		}, { maxChars: SEARCH_MAX_TEXT_CHARS }),
		lastHitIndex: () => lastHitIndex,
		hasMore: () => more
	};
}
/** 扫描和预览共用一份遍历。取消与超限都不交回半本命中，日志在帧和记录之间、归档在事件之间停。 */
function collectSearch(task, extractor, shouldStop) {
	if (shouldStop?.() === true) return "cancelled";
	try {
		if ("events" in task) for (const event of task.events) {
			if (shouldStop?.() === true) return "cancelled";
			extractor.feed(event);
			if (extractor.isExhausted()) break;
		}
		else walkSessionLog(task.raw, (record) => {
			extractor.feed(record);
			return extractor.isExhausted() ? false : void 0;
		}, {
			lineContains: MESSAGE_LINE_NEEDLES,
			...shouldStop === void 0 ? {} : { shouldStop }
		});
	} catch {
		return shouldStop?.() === true ? "cancelled" : "unreadable";
	}
	if (shouldStop?.() === true) return "cancelled";
	return extractor.finish().ok ? "ok" : "too-large";
}
function scanBody(task, shouldStop) {
	const collector = createCollector(task);
	const result = collectSearch(task, collector.extractor, shouldStop);
	if (result === "cancelled") return { kind: "cancelled" };
	if (result !== "ok") return {
		kind: "skipped",
		reason: result
	};
	return {
		kind: "hits",
		lastHitIndex: collector.lastHitIndex(),
		hits: collector.hits,
		hasMore: collector.hasMore()
	};
}
// src/server/services/search/preview.ts
/**
* 命中预览的**唯一构造**：主线程回退与 worker 共用这一份（三格窗口 + 命中序号）。
* 流式抽取只留 `target ± 1` 三槽与命中序号表（O(1) 消息内存，不将整本会话驻留堆中）。
*/
function assembleWindowPreview(rowId, groupId, query, messageIndex, hitIndices, previous, hit, next) {
	const hitIndex = hitIndices.indexOf(messageIndex);
	if (hitIndex < 0 || hit === void 0) return null;
	const hitWindow = windowOf(hit.text, query, 300, 300);
	const messagesOut = [];
	if (previous !== void 0) {
		const sliced = snippetOf(previous.text, "", 0, 200);
		messagesOut.push({
			messageIndex: previous.index,
			role: previous.role,
			time: previous.time,
			text: sliced.text,
			truncated: sliced.truncated,
			isHit: false,
			ranges: []
		});
	}
	messagesOut.push({
		messageIndex: hit.index,
		role: hit.role,
		time: hit.time,
		text: hitWindow.text,
		truncated: hitWindow.truncated,
		isHit: true,
		ranges: hitWindow.ranges
	});
	if (next !== void 0) {
		const sliced = snippetOf(next.text, "", 0, 200);
		messagesOut.push({
			messageIndex: next.index,
			role: next.role,
			time: next.time,
			text: sliced.text,
			truncated: sliced.truncated,
			isHit: false,
			ranges: []
		});
	}
	return {
		groupId,
		rowId,
		hitIndex,
		hitCount: hitIndices.length,
		previousHitMessageIndex: hitIndices[hitIndex - 1] ?? null,
		nextHitMessageIndex: hitIndices[hitIndex + 1] ?? null,
		messages: messagesOut
	};
}
function createPreviewCollector(query, previewIndex) {
	const hitIndices = [];
	let previous;
	let target;
	let next;
	return {
		extractor: createMessageExtractor((message) => {
			if (findFirstRange(message.text, query) !== void 0) hitIndices.push(message.index);
			if (message.index === previewIndex - 1) previous = message;
			else if (message.index === previewIndex) target = message;
			else if (message.index === previewIndex + 1) next = message;
		}, { maxChars: SEARCH_MAX_TEXT_CHARS }),
		finish(rowId, groupId) {
			const preview = assembleWindowPreview(rowId, groupId, query, previewIndex, hitIndices, previous, target, next);
			return preview === null ? {
				kind: "preview-error",
				reason: "bad-index"
			} : {
				kind: "preview",
				preview
			};
		}
	};
}
/** 两种来源共用取消、预算与错误判定；只有完整遍历才生成窗口和命中序号。 */
function readPreview(task, shouldStop) {
	const collector = createPreviewCollector(task.query, task.previewIndex);
	const result = collectSearch(task, collector.extractor, shouldStop);
	if (result === "cancelled") return { kind: "cancelled" };
	if (result !== "ok") return {
		kind: "preview-error",
		reason: result
	};
	return collector.finish(task.rowId, task.groupId);
}
// src/server/services/search/worker.ts
/**
* 检索 worker 的入口（产物 `lib/search-worker.js`，由同一个 tsdown 配置的第二个 entry 出）。
*
* 同一个 `ScanMessage` 按任务模式和载荷选处理函数，结果统一回 `scan-result`（ADR-0128）。
* 扫描与预览在遍历时共同检查取消位，回包前再确认一次。
*/
function reply(message) {
	parentPort?.postMessage(message);
}
parentPort?.on("message", (message) => {
	const cancelled = () => Atomics.load(message.cancel, 0) === 1;
	const { task } = message;
	let outcome;
	try {
		outcome = task.mode === "scan" ? scanBody(task, cancelled) : readPreview(task, cancelled);
	} catch {
		outcome = task.mode === "preview" ? {
			kind: "preview-error",
			reason: "unreadable"
		} : {
			kind: "skipped",
			reason: "unreadable"
		};
	}
	reply({
		kind: "scan-result",
		outcome: cancelled() ? { kind: "cancelled" } : outcome
	});
});
reply({ kind: "ready" });
export {};

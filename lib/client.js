// dsh-session-search — Client half (persistent, web module-loader format).
//
// 目标（用户需求）：在中间栏标题行（大标题那行）右端、会话菜单 ⋯ 的左侧放一个
// 胶囊形（圆角最大化）搜索框。输入关键词回车后：
//   · 会话正文里所有命中被黄色高亮（当前命中用更深的琥珀色）；
//   · 视图立即滚动到当前命中，并逐条定位；
//   · 搜索框右侧出现「上一个 / 下一个」箭头与命中计数。
//
// 设计约束（都是从这个宿主版本的实际实现里核出来的，不是假设）：
//
// 1) 位置。`conversation.session.header.utilities` 是标题行里、会话菜单 ⋯ 之前
//    的官方 list 槽位；槽位包装层是 `display:contents`，所以座位渲染出来的元素
//    直接成为工具区的 flex 子项。本插件注册为工具区最后一项（order 高），于是
//    胶囊正好落在 ⋯ 左侧，和标题、会话菜单同一行 —— 不需要向官方 DOM 注入任何
//    节点，也不占用右侧栏展开按钮所在的 corner 座位。
//
// 2) 搜索范围。正文在 `[data-chat-flow]` 里；DSH 折叠的思考/工具卡片用的是
//    `hidden="until-found"`，内容保留在 DOM 中（官方就是为浏览器查找准备的），
//    所以能搜到折叠内容。命中落在折叠区时，向 `hidden="until-found"` 的祖先
//    派发 `beforematch`，官方 useSearchableHidden 的监听器会把它展开，然后再
//    滚动定位。普通 `hidden`（真正不展示）的子树不参与匹配。
//
// 3) 高亮用 CSS Custom Highlight API（`CSS.highlights` + `::highlight()`）：
//    只建立 Range，不改造 DOM，因此对 React 渲染、流式输出、复制粘贴都零影响。
//    宿主 Chromium 支持该 API；万一不支持，计数与定位仍然工作（仅无高亮）。
//
// 4) 匹配是「字面子串、忽略大小写」（Word / PDF 的查找语义）：用转义后的
//    正则 + `giu` 折叠大小写，中文天然可用，命中计数与逐一跳转语义明确。
//    匹配不跨块级边界（段落、列表项、代码块、消息行），避免把两段文字拼成
//    一个假命中；行内元素（加粗、链接、代码片段）之间可以跨过。
//
// 5) 不接管浏览器 Ctrl+F：入口只有点击 / 聚焦这个搜索框；Enter 下一个、
//    Shift+Enter 上一个、Esc 清空。

window.__ModuleLoader__.load({
	id: "dsh-session-search",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		const React = require("react");

		const PKG = "dsh-session-search";
		const NS = "sessionSearch";

		/** 插件挂载座位：会话标题行的工具区（list 槽位，官方扩展点）。 */
		const MOUNT_SLOT = "conversation.session.header.utilities";
		/** 正文根：Chat 视图的滚动列；退回 slot 包装元素。 */
		const CHAT_SELECTORS = ["[data-chat-flow]", '[data-slot="conversation.chat.flow"]'];

		/** 两个 Highlight 名必须与下方 CSS 的 ::highlight() 选择器一致。 */
		const HL_ALL = "dsh-session-search";
		const HL_CURRENT = "dsh-session-search-current";
		/** 高亮 Range 的上限：计数保持完整，只限制注册进 CSS.highlights 的数量。 */
		const MAX_HIGHLIGHT = 2000;

		/* ================================================================
		   1. 纯函数层（可单独测试；不触碰 document）
		   ================================================================ */

		const REGEX_SPECIAL = /[.*+?^${}()|[\]\\]/g;

		/** 查询串规范化：去首尾空白（中间空白保留，按字面匹配）。 */
		function normalizeQuery(raw) {
			return typeof raw === "string" ? raw.trim() : "";
		}

		/** 把查询串转成字面量正则片段。 */
		function escapeRegExp(text) {
			return String(text).replace(REGEX_SPECIAL, "\\$&");
		}

		/**
		 * 全部大小写不敏感的命中区间。
		 * @param text - 待搜索文本。
		 * @param query - 已规范化的查询串。
		 * @returns `{ index, length }` 列表；`length` 取正则实际匹配长度（大小写折叠后可能与查询串长度不同）。
		 */
		function findIndices(text, query) {
			const out = [];
			if (typeof text !== "string" || text.length === 0) return out;
			const needle = normalizeQuery(query);
			if (needle.length === 0) return out;
			let re;
			try {
				re = new RegExp(escapeRegExp(needle), "giu");
			} catch (err) {
				return out;
			}
			for (;;) {
				const match = re.exec(text);
				if (match === null) break;
				const length = match[0].length;
				out.push({ index: match.index, length });
				// 非空查询不可能产生零长匹配，但显式推进保证永不空转。
				re.lastIndex = match.index + (length > 0 ? length : 1);
				if (out.length > 50000) break;
			}
			return out;
		}

		/** 块级标签：跨这些边界不产生命中（与浏览器查找的段落语义一致）。 */
		const BLOCK_TAGS = new Set([
			"ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "DD", "DETAILS", "DIALOG", "DIV", "DL", "DT",
			"FIELDSET", "FIGCAPTION", "FIGURE", "FOOTER", "FORM", "H1", "H2", "H3", "H4", "H5", "H6",
			"HEADER", "HR", "LI", "MAIN", "NAV", "OL", "P", "PRE", "SECTION", "SUMMARY", "TABLE",
			"TBODY", "TD", "TFOOT", "TH", "THEAD", "TR", "UL",
		]);

		/** 整棵子树都不参与匹配的标签。 */
		const SKIP_TAGS = new Set([
			"SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TEXTAREA", "INPUT", "SELECT", "OPTION",
			"SVG", "CANVAS", "VIDEO", "AUDIO", "IFRAME", "OBJECT", "EMBED",
		]);

		function attrOf(el, name) {
			if (el === null || el === undefined) return null;
			if (typeof el.getAttribute === "function") return el.getAttribute(name);
			const attrs = el.attributes;
			if (attrs !== null && typeof attrs === "object") {
				const value = attrs[name];
				return value === undefined ? null : value;
			}
			return null;
		}

		function hasClass(el, name) {
			const list = el === null || el === undefined ? null : el.classList;
			if (list !== null && list !== undefined && typeof list.contains === "function") return list.contains(name);
			const raw = attrOf(el, "class");
			return typeof raw === "string" && raw.split(/\s+/u).indexOf(name) >= 0;
		}

		/**
		 * 该元素子树是否整体不参与匹配。
		 * `hidden="until-found"` 是可被查找展开的折叠内容，必须参与。
		 */
		function shouldSkipElement(el) {
			if (el === null || el === undefined) return true;
			const tag = el.tagName === undefined || el.tagName === null ? "" : String(el.tagName).toUpperCase();
			if (SKIP_TAGS.has(tag)) return true;
			if (hasClass(el, "sr-only") || hasClass(el, "katex-mathml")) return true;
			if (attrOf(el, "data-text-interaction-exclude") !== null) return true;
			if (attrOf(el, "data-dsh-session-search") !== null) return true;
			const hidden = attrOf(el, "hidden");
			if (hidden !== null && hidden !== "until-found") return true;
			return false;
		}

		/**
		 * 把子树里的文本节点按文档顺序拼成一条可搜索字符串，并保留「字符偏移 → 文本节点」映射。
		 * 块级边界与被跳过的子树处插入换行分隔符，保证查询不会跨块假命中。
		 * @param root - 正文根元素。
		 * @param options - 可选：`shouldSkip` 覆盖默认跳过判定（测试用）。
		 * @returns `{ text, parts }`，`parts[i]` 为 `{ node, start, length }`。
		 */
		function collectTextIndex(root, options) {
			const opts = options === null || options === undefined ? {} : options;
			const skip = typeof opts.shouldSkip === "function" ? opts.shouldSkip : shouldSkipElement;
			const parts = [];
			let text = "";
			let pending = "";

			function pushText(node, value) {
				text += pending;
				pending = "";
				parts.push({ node, start: text.length, length: value.length });
				text += value;
			}

			function walk(el) {
				let child = el.firstChild === undefined ? null : el.firstChild;
				while (child !== null) {
					const type = child.nodeType;
					if (type === 3) {
						const value = typeof child.nodeValue === "string" ? child.nodeValue : child.data;
						if (typeof value === "string" && value.length > 0) pushText(child, value);
					} else if (type === 1) {
						if (skip(child)) {
							pending = "\n";
						} else {
							const tag = child.tagName === undefined || child.tagName === null ? "" : String(child.tagName).toUpperCase();
							const block = BLOCK_TAGS.has(tag);
							if (block) pending = "\n";
							walk(child);
							if (block) pending = "\n";
						}
					}
					child = child.nextSibling === undefined ? null : child.nextSibling;
				}
			}

			walk(root);
			return { text, parts };
		}

		/** 二分查找包含某个字符偏移的 part 下标。 */
		function partIndexAt(parts, offset) {
			let lo = 0;
			let hi = parts.length - 1;
			while (lo <= hi) {
				const mid = (lo + hi) >> 1;
				const part = parts[mid];
				if (offset < part.start) {
					hi = mid - 1;
				} else if (offset >= part.start + part.length) {
					lo = mid + 1;
				} else {
					return mid;
				}
			}
			return -1;
		}

		/**
		 * 字符区间 → DOM 端点（可跨文本节点，例如「加粗」被拆成多个节点）。
		 * @param parts - `collectTextIndex` 的映射。
		 * @param start - 命中起点（含）。
		 * @param end - 命中终点（不含）。
		 * @returns `{ startNode, startOffset, endNode, endOffset }` 或 null。
		 */
		function matchToPoints(parts, start, end) {
			if (!Array.isArray(parts) || parts.length === 0) return null;
			if (!(end > start) || start < 0) return null;
			const a = partIndexAt(parts, start);
			const b = partIndexAt(parts, end - 1);
			if (a < 0 || b < 0) return null;
			const pa = parts[a];
			const pb = parts[b];
			return {
				startNode: pa.node,
				startOffset: start - pa.start,
				endNode: pb.node,
				endOffset: end - 1 - pb.start + 1,
			};
		}

		/**
		 * 一次完整匹配：拼接串 + 映射 + 查询串 → 端点列表。
		 * @returns 端点描述数组（空数组表示无命中）。
		 */
		function findSegments(text, query, parts) {
			const out = [];
			const hits = findIndices(text, query);
			for (let i = 0; i < hits.length; i++) {
				const points = matchToPoints(parts, hits[i].index, hits[i].index + hits[i].length);
				if (points !== null) out.push(points);
			}
			return out;
		}

		/** 环形下标。 */
		function wrapIndex(value, total) {
			if (!Number.isFinite(total) || total <= 0) return -1;
			const n = Math.trunc(value) % total;
			return n < 0 ? n + total : n;
		}

		/**
		 * 解析跳转目标下标。
		 * @param current - 当前下标（-1 表示尚未定位）。
		 * @param action - "first" | "last" | "next" | "prev" | 数字下标。
		 * @param total - 命中总数。
		 */
		function resolveTargetIndex(current, action, total) {
			if (!Number.isFinite(total) || total <= 0) return -1;
			if (typeof action === "number") return wrapIndex(action, total);
			if (action === "first") return 0;
			if (action === "last") return total - 1;
			if (action === "next") return current < 0 ? 0 : wrapIndex(current + 1, total);
			if (action === "prev") return current < 0 ? total - 1 : wrapIndex(current - 1, total);
			return current < 0 ? 0 : wrapIndex(current, total);
		}

		/* ================================================================
		   2. 样式
		   ================================================================ */

		const CSS = `
.dss-host{display:inline-flex;align-items:center;min-width:0;flex:none}
.dss-pill{position:relative;display:flex;align-items:center;gap:3px;box-sizing:border-box;width:clamp(140px,16vw,204px);height:26px;padding:0 5px 0 9px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:12px;line-height:16px;transition:border-color .15s ease,background-color .15s ease}
.dss-pill:hover{border-color:var(--dsw-alias-border-l2)}
.dss-pill:focus-within{border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 1px var(--dsw-alias-brand-primary)}
.dss-icon{display:flex;flex:none;align-items:center;color:var(--dsw-alias-label-secondary)}
.dss-icon svg{width:13px;height:13px;display:block}
.dss-input{flex:1 1 auto;min-width:0;width:100%;margin:0;padding:0 1px;border:0;outline:0;background:transparent;color:inherit;font:inherit;line-height:16px}
.dss-input::placeholder{color:var(--dsw-alias-label-secondary);opacity:.9}
.dss-count{display:none;flex:none;color:var(--dsw-alias-label-secondary);font-size:11px;font-variant-numeric:tabular-nums;white-space:nowrap;padding:0 2px}
.dss-pill.is-active .dss-count{display:inline}
.dss-pill.is-empty .dss-count{color:var(--dsw-alias-state-warn-primary)}
.dss-nav{display:none;flex:none;align-items:center}
.dss-pill.is-active .dss-nav{display:flex}
.dss-btn{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;padding:0;border:0;border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;font:inherit}
.dss-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dss-btn:disabled{opacity:.35;cursor:default}
.dss-btn svg{width:12px;height:12px;display:block}
.dss-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-1px}
.dss-clear{display:none}
.dss-pill.has-text .dss-clear{display:inline-flex}
@media (max-width:900px){.dss-pill{width:clamp(118px,14vw,160px)}}
/* macOS 桌面端：标题行整行是窗口拖拽区，工具区被官方标成 no-drag；这里再对
   自己的宿主与胶囊显式声明一次，避免点击胶囊内边距时变成拖窗口。 */
html[data-platform='darwin'] .dss-host,
html[data-platform='darwin'] .dss-host *{-webkit-app-region:no-drag}
::highlight(dsh-session-search){background-color:#ffe066;color:#1b1500}
::highlight(dsh-session-search-current){background-color:#ffb224;color:#2a1a00}
body[data-ds-dark-theme] ::highlight(dsh-session-search){background-color:#7a5f00;color:#fff3c4}
body[data-ds-dark-theme] ::highlight(dsh-session-search-current){background-color:#d9a400;color:#241a00}
`;

		/* ================================================================
		   3. 官方 locale 字典（ctx.locale.register）
		   ================================================================ */

		const ZH = {
			label: "在会话中查找",
			placeholder: "搜索会话内容…",
			prev: "上一个匹配（Shift+Enter）",
			next: "下一个匹配（Enter）",
			clear: "清除搜索",
			noResults: "无匹配结果",
			noHighlight: "当前环境不支持高亮 API，仅保留计数与定位",
		};

		const EN = {
			label: "Find in conversation",
			placeholder: "Search conversation…",
			prev: "Previous match (Shift+Enter)",
			next: "Next match (Enter)",
			clear: "Clear search",
			noResults: "No matches",
			noHighlight: "Highlights unavailable here; counting and jumping still work",
		};

		const DICTS = { zh: ZH, en: EN };

		/* ================================================================
		   4. 运行时辅助
		   ================================================================ */

		let styleEl = null;

		/** 包内样式表：随 apply 的 effect 回收。 */
		function insertCss(css) {
			const doc = typeof document === "undefined" ? undefined : document;
			if (doc === undefined || doc === null || doc.head === undefined || doc.head === null) return function () {};
			if (styleEl === null || !doc.contains(styleEl)) {
				styleEl = doc.createElement("style");
				styleEl.setAttribute("data-plugin", PKG);
				styleEl.setAttribute("data-plugin-css", PKG);
				doc.head.appendChild(styleEl);
			}
			const node = doc.createTextNode(css);
			styleEl.appendChild(node);
			return function dispose() {
				if (node.parentNode === styleEl) styleEl.removeChild(node);
			};
		}

		const SVG_PATHS = {
			search: "M7 2.75a4.25 4.25 0 1 0 0 8.5 4.25 4.25 0 0 0 0-8.5ZM10.2 10.2 13.75 13.75",
			"chevron-up": "M3.5 9.5 8 5l4.5 4.5",
			"chevron-down": "M3.5 6.5 8 11l4.5-4.5",
			close: "M4.25 4.25l7.5 7.5M11.75 4.25l-7.5 7.5",
		};

		function svgIcon(doc, kind) {
			const svgNs = "http://www.w3.org/2000/svg";
			const svg = doc.createElementNS(svgNs, "svg");
			svg.setAttribute("viewBox", "0 0 16 16");
			svg.setAttribute("fill", "none");
			svg.setAttribute("stroke", "currentColor");
			svg.setAttribute("stroke-width", "1.5");
			svg.setAttribute("stroke-linecap", "round");
			svg.setAttribute("stroke-linejoin", "round");
			svg.setAttribute("aria-hidden", "true");
			svg.setAttribute("focusable", "false");
			const path = doc.createElementNS(svgNs, "path");
			path.setAttribute("d", SVG_PATHS[kind] || SVG_PATHS.search);
			svg.appendChild(path);
			return svg;
		}

		/** 正文根：优先 Chat 视图的滚动列。 */
		function findChatRoot(doc) {
			for (let i = 0; i < CHAT_SELECTORS.length; i++) {
				const hit = doc.querySelector(CHAT_SELECTORS[i]);
				if (hit !== null && hit !== undefined) return hit;
			}
			return null;
		}

		function hasHighlightApi(win, doc) {
			return Boolean(
				win
				&& typeof win.Highlight === "function"
				&& win.CSS !== undefined && win.CSS !== null && win.CSS.highlights !== undefined && win.CSS.highlights !== null
				&& typeof doc.createRange === "function"
			);
		}

		/**
		 * 建一个会话内查找控制器：胶囊 UI + 匹配状态 + 高亮 + 定位。
		 * @param options - `sessionId` / `t` / `locale` / `host`（座位渲染出来的宿主元素）。
		 * @returns `{ destroy }`；控制器自持所有监听与计时器。
		 */
		function createSearchController(options) {
			const sessionId = options.sessionId;
			const t = typeof options.t === "function" ? options.t : function (key) { return key; };
			const locale = options.locale;
			const host = options.host;
			const doc = document;
			const win = doc.defaultView || window;
			const EventCtor = typeof win.Event === "function" ? win.Event : Event;
			const state = {
				query: "",
				searched: null,
				matches: [],
				index: -1,
				root: null,
				observedRoot: null,
				supported: hasHighlightApi(win, doc),
				disposed: false,
			};

			if (!state.supported) {
				console.warn("[dsh-session-search] " + t("noHighlight"));
			}

			/* ---------------- DOM ---------------- */

			const pill = doc.createElement("div");
			pill.className = "dss-pill";
			pill.setAttribute("data-dsh-session-search", "");
			pill.setAttribute("data-dsh-session-search-pill", "");
			pill.setAttribute("role", "search");

			const icon = doc.createElement("span");
			icon.className = "dss-icon";
			icon.setAttribute("aria-hidden", "true");
			icon.appendChild(svgIcon(doc, "search"));

			const input = doc.createElement("input");
			input.className = "dss-input";
			input.setAttribute("type", "text");
			input.setAttribute("autocomplete", "off");
			input.setAttribute("autocapitalize", "off");
			input.setAttribute("spellcheck", "false");
			input.setAttribute("enterkeyhint", "search");

			const count = doc.createElement("span");
			count.className = "dss-count";
			count.setAttribute("role", "status");
			count.setAttribute("aria-live", "polite");

			const nav = doc.createElement("span");
			nav.className = "dss-nav";

			function makeButton(role, iconKind) {
				const button = doc.createElement("button");
				button.className = "dss-btn";
				button.setAttribute("type", "button");
				button.setAttribute("data-dss-action", role);
				button.appendChild(svgIcon(doc, iconKind));
				// 按下时不抢走输入框焦点：Enter 仍然作用在搜索框上。
				button.addEventListener("mousedown", function (event) {
					if (typeof event.preventDefault === "function") event.preventDefault();
				});
				return button;
			}

			const prevBtn = makeButton("prev", "chevron-up");
			const nextBtn = makeButton("next", "chevron-down");
			const clearBtn = makeButton("clear", "close");
			clearBtn.classList.add("dss-clear");

			nav.appendChild(prevBtn);
			nav.appendChild(nextBtn);
			pill.appendChild(icon);
			pill.appendChild(input);
			pill.appendChild(count);
			pill.appendChild(nav);
			pill.appendChild(clearBtn);
			if (host !== null && host !== undefined && typeof host.appendChild === "function") host.appendChild(pill);

			function refreshLabels() {
				input.placeholder = t("placeholder");
				input.setAttribute("aria-label", t("label"));
				pill.setAttribute("aria-label", t("label"));
				prevBtn.setAttribute("aria-label", t("prev"));
				prevBtn.title = t("prev");
				nextBtn.setAttribute("aria-label", t("next"));
				nextBtn.title = t("next");
				clearBtn.setAttribute("aria-label", t("clear"));
				clearBtn.title = t("clear");
				if (state.searched !== null && state.matches.length === 0) count.title = t("noResults");
				else count.removeAttribute("title");
			}

			/* ---------------- 高亮 ---------------- */

			function rangeOf(points) {
				try {
					const range = doc.createRange();
					range.setStart(points.startNode, points.startOffset);
					range.setEnd(points.endNode, points.endOffset);
					return range;
				} catch (err) {
					return null;
				}
			}

			function clearHighlights() {
				if (!state.supported) return;
				try {
					win.CSS.highlights.delete(HL_ALL);
					win.CSS.highlights.delete(HL_CURRENT);
				} catch (err) {
					/* 引擎卸载中：忽略 */
				}
			}

			function applyHighlights() {
				if (!state.supported) return;
				try {
					const ranges = [];
					const limit = Math.min(state.matches.length, MAX_HIGHLIGHT);
					for (let i = 0; i < limit; i++) {
						const range = rangeOf(state.matches[i]);
						if (range !== null) ranges.push(range);
					}
					if (ranges.length > 0) win.CSS.highlights.set(HL_ALL, new win.Highlight(...ranges));
					else win.CSS.highlights.delete(HL_ALL);
					const current = state.index >= 0 ? rangeOf(state.matches[state.index]) : null;
					if (current !== null) win.CSS.highlights.set(HL_CURRENT, new win.Highlight(current));
					else win.CSS.highlights.delete(HL_CURRENT);
				} catch (err) {
					console.warn("[dsh-session-search] highlight failed:", err);
				}
			}

			/* ---------------- 定位 ---------------- */

			const jumpTimers = [];

			function clearJumpTimers() {
				while (jumpTimers.length > 0) win.clearTimeout(jumpTimers.pop());
			}

			function elementOf(node) {
				if (node === null || node === undefined) return null;
				if (node.nodeType === 1) return node;
				return node.parentElement === undefined ? null : node.parentElement;
			}

			/** 展开命中所在的折叠区（官方 useSearchableHidden 监听 beforematch）。 */
			function revealFolded(el) {
				const hidden = [];
				let cursor = el;
				while (cursor !== null && cursor !== undefined && cursor !== state.root) {
					if (typeof cursor.getAttribute === "function" && cursor.getAttribute("hidden") === "until-found") hidden.push(cursor);
					cursor = cursor.parentElement === undefined ? null : cursor.parentElement;
				}
				if (hidden.length === 0) return false;
				for (let i = hidden.length - 1; i >= 0; i--) {
					try {
						hidden[i].dispatchEvent(new EventCtor("beforematch"));
					} catch (err) {
						/* 监听器缺失：继续尝试外层 */
					}
				}
				return true;
			}

			function centerOn(el) {
				try {
					el.scrollIntoView({ block: "center", inline: "nearest", behavior: "auto" });
				} catch (err) {
					try {
						el.scrollIntoView();
					} catch (err2) {
						/* 已从 DOM 移除：忽略 */
					}
				}
			}

			function jumpTo(index) {
				const points = state.matches[index];
				if (points === undefined) return;
				const el = elementOf(points.startNode);
				if (el === null) return;
				const revealed = revealFolded(el);
				clearJumpTimers();
				// 折叠展开有过渡：先让 React 落地，再补一次校正滚动。
				jumpTimers.push(win.setTimeout(function () { centerOn(el); }, revealed ? 90 : 0));
				if (revealed) jumpTimers.push(win.setTimeout(function () { centerOn(el); }, 360));
			}

			/* ---------------- 状态 → UI ---------------- */

			function updateChrome() {
				const raw = typeof input.value === "string" ? input.value : "";
				const active = state.searched !== null && state.searched.length > 0;
				const total = state.matches.length;
				pill.classList.toggle("is-active", active);
				pill.classList.toggle("is-empty", active && total === 0);
				pill.classList.toggle("has-text", raw.length > 0);
				if (!active) {
					count.textContent = "";
				} else if (total === 0) {
					count.textContent = "0/0";
				} else {
					count.textContent = (state.index + 1) + "/" + total;
				}
				const disabled = !active || total === 0;
				prevBtn.disabled = disabled;
				nextBtn.disabled = disabled;
				prevBtn.setAttribute("aria-disabled", disabled ? "true" : "false");
				nextBtn.setAttribute("aria-disabled", disabled ? "true" : "false");
			}

			/* ---------------- 搜索 ---------------- */

			function rebuild(query) {
				const root = findChatRoot(doc);
				state.root = root;
				// 视图切换会换掉正文根：立刻改观察新根，否则旧根不再变化、计数永远不刷新。
				if (root !== state.observedRoot) watchChat();
				if (root === null) {
					state.matches = [];
					return;
				}
				const index = collectTextIndex(root);
				state.matches = findSegments(index.text, query, index.parts);
			}

			function startSearch(action) {
				const query = normalizeQuery(typeof input.value === "string" ? input.value : "");
				state.query = typeof input.value === "string" ? input.value : "";
				state.searched = query;
				if (query.length === 0) {
					state.matches = [];
					state.index = -1;
					clearHighlights();
					updateChrome();
					return;
				}
				rebuild(query);
				if (state.matches.length === 0) {
					state.index = -1;
					applyHighlights();
					updateChrome();
					return;
				}
				state.index = resolveTargetIndex(-1, action, state.matches.length);
				applyHighlights();
				updateChrome();
				jumpTo(state.index);
			}

			function move(delta) {
				if (state.matches.length === 0) return;
				const next = resolveTargetIndex(state.index, delta > 0 ? "next" : "prev", state.matches.length);
				state.index = next;
				applyHighlights();
				updateChrome();
				jumpTo(next);
			}

			function clearAll(options2) {
				const opts = options2 === null || options2 === undefined ? {} : options2;
				input.value = "";
				state.query = "";
				state.searched = null;
				state.matches = [];
				state.index = -1;
				clearHighlights();
				clearJumpTimers();
				updateChrome();
				if (opts.focus === true && typeof input.focus === "function") input.focus();
				if (opts.blur === true && typeof input.blur === "function") input.blur();
			}

			/** 输入变化：已搜索过的内容一旦被改，旧的命中与高亮立即失效。 */
			function handleInput() {
				state.query = typeof input.value === "string" ? input.value : "";
				if (state.searched !== null && normalizeQuery(state.query) !== state.searched) {
					state.searched = null;
					state.matches = [];
					state.index = -1;
					clearHighlights();
					clearJumpTimers();
				}
				updateChrome();
			}

			/* ---------------- 事件 ---------------- */

			input.addEventListener("input", handleInput);

			input.addEventListener("keydown", function (event) {
				if (event.isComposing === true) return;
				const key = event.key;
				if (key === "Enter") {
					if (typeof event.preventDefault === "function") event.preventDefault();
					if (state.searched === null || normalizeQuery(typeof input.value === "string" ? input.value : "") !== state.searched) {
						startSearch(event.shiftKey === true ? "last" : "first");
					} else {
						move(event.shiftKey === true ? -1 : 1);
					}
					return;
				}
				if (key === "Escape") {
					if (typeof event.preventDefault === "function") event.preventDefault();
					clearAll({ blur: true });
				}
			});

			prevBtn.addEventListener("click", function () {
				if (state.searched === null) startSearch("last");
				else move(-1);
			});

			nextBtn.addEventListener("click", function () {
				if (state.searched === null) startSearch("first");
				else move(1);
			});

			clearBtn.addEventListener("click", function () {
				clearAll({ focus: true });
			});

			// 点胶囊的空白处（图标、内边距）也聚焦输入框：各平台一致，
			// macOS 上也不会因为落在拖拽区而没反应。
			pill.addEventListener("click", function (event) {
				if (event.target === input) return;
				if (typeof input.focus === "function") input.focus();
			});

			/* ---------------- 正文变化时的计数刷新 ---------------- */

			let refreshTimer = null;
			let chatObserver = null;

			function refresh() {
				refreshTimer = null;
				if (state.disposed || state.searched === null) return;
				const current = state.matches[state.index];
				const anchorKey = current === undefined ? null : { node: current.startNode, offset: current.startOffset };
				rebuild(state.searched);
				let index = -1;
				if (anchorKey !== null) {
					for (let i = 0; i < state.matches.length; i++) {
						if (state.matches[i].startNode === anchorKey.node && state.matches[i].startOffset === anchorKey.offset) {
							index = i;
							break;
						}
					}
				}
				if (index < 0 && state.matches.length > 0) {
					index = Math.min(Math.max(state.index, 0), state.matches.length - 1);
				}
				state.index = index;
				applyHighlights();
				updateChrome();
				if (state.root !== state.observedRoot) watchChat();
			}

			function watchChat() {
				const root = findChatRoot(doc);
				state.observedRoot = root;
				if (chatObserver !== null) chatObserver.disconnect();
				chatObserver = null;
				if (root === null) return;
				chatObserver = new win.MutationObserver(function () {
					if (state.searched === null || state.disposed) return;
					if (refreshTimer !== null) win.clearTimeout(refreshTimer);
					refreshTimer = win.setTimeout(refresh, 320);
				});
				chatObserver.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["hidden"] });
			}

			/* ---------------- locale 跟随 ---------------- */

			let unsubscribeLocale = null;
			if (locale !== null && locale !== undefined && typeof locale.subscribe === "function") {
				try {
					unsubscribeLocale = locale.subscribe(function () {
						refreshLabels();
						updateChrome();
					});
				} catch (err) {
					unsubscribeLocale = null;
				}
			}

			/* ---------------- 启动 ---------------- */

			refreshLabels();
			updateChrome();
			watchChat();

			return {
				sessionId,
				pill,
				input,
				count,
				state,
				refresh: refresh,
				destroy: function destroy() {
					if (state.disposed) return;
					state.disposed = true;
					if (refreshTimer !== null) win.clearTimeout(refreshTimer);
					clearJumpTimers();
					if (chatObserver !== null) chatObserver.disconnect();
					if (typeof unsubscribeLocale === "function") unsubscribeLocale();
					clearHighlights();
					if (pill.parentNode !== null && pill.parentNode !== undefined) pill.parentNode.removeChild(pill);
				},
			};
		}

		/* ================================================================
		   5. 座位组件：渲染一个宿主元素，胶囊由控制器挂进去
		   ================================================================ */

		let liveController = null;

		function makeSeat(options) {
			const translate = options.t;
			const locale = options.locale;
			return function SessionSearchSeat(props) {
				const sessionId = props === null || props === undefined ? undefined : props.sessionId;
				const hostRef = React.useRef(null);
				React.useEffect(function mountController() {
					const host = hostRef.current;
					if (host === null || host === undefined) return undefined;
					if (typeof sessionId !== "string" || sessionId === "") return undefined;
					if (liveController !== null) {
						try {
							liveController.destroy();
						} catch (err) {
							console.error("[dsh-session-search] previous controller teardown failed:", err);
						}
						liveController = null;
					}
					let controller = null;
					try {
						controller = createSearchController({ sessionId, t: translate, locale, host });
					} catch (err) {
						console.error("[dsh-session-search] mount failed:", err);
						return undefined;
					}
					liveController = controller;
					return function unmountController() {
						if (liveController === controller) liveController = null;
						try {
							controller.destroy();
						} catch (err) {
							console.error("[dsh-session-search] teardown failed:", err);
						}
					};
				}, [sessionId]);
				return React.createElement("span", { className: "dss-host", ref: hostRef });
			};
		}

		/* ================================================================
		   6. 插件入口
		   ================================================================ */

		function apply(ctx) {
			const slots = ctx.get === undefined ? undefined : ctx.get("slots");
			if (slots === undefined || slots === null || typeof slots.register !== "function") {
				console.error("[dsh-session-search] slots service unavailable; the search box cannot mount");
				return;
			}

			ctx.effect(function installCss() {
				return insertCss(CSS);
			});

			let locale = typeof ctx.locale === "undefined" ? undefined : ctx.locale;
			if (locale === undefined && typeof ctx.get === "function") locale = ctx.get("locale");

			let translate = function (key) { return key; };
			if (locale !== undefined && locale !== null && typeof locale.register === "function") {
				ctx.effect(function installDictionaries() {
					return locale.register(NS, DICTS);
				}, "session-search: dictionaries");
				if (typeof locale.bind === "function") translate = locale.bind(NS);
			}

			const seat = makeSeat({ t: translate, locale });

			ctx.effect(function installSeat() {
				return slots.inject(MOUNT_SLOT, function () {
					// order 取一个很大的值：排在官方工具（负 order）之后，成为工具区最后一项，
					// 也就正好落在会话菜单 ⋯ 的左侧。
					return slots.register({ name: MOUNT_SLOT, id: PKG, order: 100 }, seat);
				});
			});
		}

		exports.apply = apply;
		exports.inject = ["slots", "locale"];
		/* 只供 test/session-search.test.mjs 断言纯函数；宿主不读取该字段。 */
		exports.__test = {
			normalizeQuery,
			escapeRegExp,
			findIndices,
			collectTextIndex,
			matchToPoints,
			findSegments,
			wrapIndex,
			resolveTargetIndex,
			shouldSkipElement,
			findChatRoot,
			makeSeat,
			createSearchController,
			HL_ALL,
			HL_CURRENT,
			MOUNT_SLOT,
		};

		return module.exports;
	}
});

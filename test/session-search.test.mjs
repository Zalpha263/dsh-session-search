// dsh-session-search 测试：纯匹配逻辑 + 最小 DOM 冒烟。
//
// 为什么要有最小 DOM 冒烟：lib/client.js 是手写的 __ModuleLoader__ bundle，`node --check`
// 只能证明「能解析」，证明不了「能挂载」（本项目吃过一次：语法通过、面板一片空白）。
// 这里用一个够用的假 DOM 把真实 bundle 跑起来，覆盖：
//   ① bundle 注册与导出（apply / inject / 座位注册）
//   ② 匹配核心：大小写不敏感字面匹配、中文、正则特殊字符、块级边界不跨块
//   ③ 折叠内容：hidden="until-found" 参与匹配且定位时派发 beforematch 展开
//   ④ 落点：优先标签行右端（⋯ 右侧），标签行缺失时退回标题行工具区
//   ⑤ 交互：Enter 下一个（环绕）、Shift+Enter 上一个、清除按钮、计数文本
//
// 运行：node test/session-search.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = fs.readFileSync(path.join(here, "..", "lib", "client.js"), "utf8");

/* ================= 最小 DOM ================= */

class FakeEvent {
	constructor(type, init) {
		this.type = type;
		this.defaultPrevented = false;
		Object.assign(this, init || {});
	}
	preventDefault() {
		this.defaultPrevented = true;
	}
}

class FakeNode {
	constructor() {
		this.parentNode = null;
		this.childNodes = [];
	}
	appendChild(child) {
		if (child.parentNode !== null) child.parentNode.removeChild(child);
		child.parentNode = this;
		this.childNodes.push(child);
		return child;
	}
	removeChild(child) {
		const at = this.childNodes.indexOf(child);
		if (at >= 0) this.childNodes.splice(at, 1);
		child.parentNode = null;
		return child;
	}
	get firstChild() {
		return this.childNodes[0] ?? null;
	}
	get lastChild() {
		return this.childNodes[this.childNodes.length - 1] ?? null;
	}
	get nextSibling() {
		if (this.parentNode === null) return null;
		const list = this.parentNode.childNodes;
		const at = list.indexOf(this);
		return at < 0 ? null : list[at + 1] ?? null;
	}
	get parentElement() {
		return this.parentNode !== null && this.parentNode.nodeType === 1 ? this.parentNode : null;
	}
	get isConnected() {
		let cursor = this;
		while (cursor.parentNode !== null) cursor = cursor.parentNode;
		return cursor === this.ownerDocumentRef?.body || cursor.tagName === "BODY";
	}
}

class FakeText extends FakeNode {
	constructor(value) {
		super();
		this.nodeType = 3;
		this.nodeValue = value;
	}
	get data() {
		return this.nodeValue;
	}
}

class FakeElement extends FakeNode {
	constructor(tagName) {
		super();
		this.nodeType = 1;
		this.tagName = String(tagName).toUpperCase();
		this.namespaceURI = null;
		this._attrs = Object.create(null);
		this._classes = new Set();
		this._listeners = Object.create(null);
		this.textContent = "";
		this.value = "";
		this.disabled = false;
		this.title = "";
		this.placeholder = "";
		this.style = {};
		this.scrollCount = 0;
		const self = this;
		this.classList = {
			add(...names) {
				for (const name of names) self._classes.add(name);
			},
			contains(name) {
				return self._classes.has(name);
			},
			toggle(name, force) {
				const next = force === undefined ? !self._classes.has(name) : Boolean(force);
				if (next) self._classes.add(name);
				else self._classes.delete(name);
				return next;
			},
		};
	}
	get className() {
		return Array.from(this._classes).join(" ");
	}
	set className(value) {
		this._classes = new Set(String(value).split(/\s+/u).filter(Boolean));
	}
	setAttribute(name, value) {
		this._attrs[name] = String(value);
	}
	getAttribute(name) {
		return Object.prototype.hasOwnProperty.call(this._attrs, name) ? this._attrs[name] : null;
	}
	removeAttribute(name) {
		delete this._attrs[name];
	}
	hasAttribute(name) {
		return Object.prototype.hasOwnProperty.call(this._attrs, name);
	}
	addEventListener(type, fn) {
		(this._listeners[type] ||= []).push(fn);
	}
	removeEventListener(type, fn) {
		const list = this._listeners[type];
		if (list === undefined) return;
		const at = list.indexOf(fn);
		if (at >= 0) list.splice(at, 1);
	}
	dispatchEvent(event) {
		event.target = this;
		const list = this._listeners[event.type];
		if (list === undefined) return true;
		for (const fn of list.slice()) fn.call(this, event);
		return !event.defaultPrevented;
	}
	focus() {
		this.focusCount = (this.focusCount ?? 0) + 1;
	}
	blur() {
		this.blurCount = (this.blurCount ?? 0) + 1;
	}
	scrollIntoView() {
		this.scrollCount += 1;
	}
}

class FakeDocument {
	constructor() {
		this.body = new FakeElement("body");
		this.head = new FakeElement("head");
		this.defaultView = null;
		this._selectors = new Map();
	}
	createElement(tag) {
		return new FakeElement(tag);
	}
	createElementNS(ns, tag) {
		const el = new FakeElement(tag);
		el.namespaceURI = ns;
		return el;
	}
	createTextNode(value) {
		return new FakeText(value);
	}
	contains() {
		return true;
	}
	querySelector(selector) {
		return this._selectors.get(selector) ?? null;
	}
	setSelector(selector, el) {
		this._selectors.set(selector, el);
	}
	createRange() {
		return {
			start: null,
			end: null,
			setStart(node, offset) {
				this.start = [node, offset];
			},
			setEnd(node, offset) {
				this.end = [node, offset];
			},
		};
	}
	addEventListener() {}
	removeEventListener() {}
}

class FakeMutationObserver {
	constructor(callback) {
		this.callback = callback;
		this.connected = false;
	}
	observe() {
		this.connected = true;
	}
	disconnect() {
		this.connected = false;
	}
}

const quietConsole = {
	log() {},
	warn() {},
	error() {},
	info() {},
};

function makeWindow(doc) {
	const win = {
		document: doc,
		__ModuleLoader__: { load() {} },
		setTimeout,
		clearTimeout,
		Event: FakeEvent,
		MutationObserver: FakeMutationObserver,
		CSS: undefined,
		Highlight: undefined,
		matchMedia() {
			return { matches: false, addEventListener() {}, removeEventListener() {} };
		},
	};
	doc.defaultView = win;
	return win;
}

/* ================= 加载 bundle ================= */

function loadPlugin() {
	const doc = new FakeDocument();
	const win = makeWindow(doc);
	let captured = null;
	win.__ModuleLoader__.load = (definition) => {
		captured = definition;
	};
	const sandbox = { window: win, document: doc, console: quietConsole, setTimeout, clearTimeout };
	vm.createContext(sandbox);
	vm.runInContext(SOURCE, sandbox, { filename: "lib/client.js" });
	assert.ok(captured !== null, "module loader receive a definition");
	const reactStub = {
		pending: [],
		refs: [],
		useEffect(fn) {
			reactStub.pending.push(fn);
		},
		useRef(initial) {
			const ref = { current: initial ?? null };
			reactStub.refs.push(ref);
			return ref;
		},
		createElement(type, props, ...children) {
			return { type, props: props ?? {}, children };
		},
		flush() {
			const list = reactStub.pending.splice(0);
			return list.map((fn) => fn());
		},
	};
	const mod = captured.factory((name) => {
		if (name === "react") return reactStub;
		throw new Error("unexpected require: " + name);
	});
	return { mod, doc, win, sandbox, id: captured.id, test: mod.__test, react: reactStub };
}

function fire(el, type, props) {
	const event = new FakeEvent(type, props);
	el.dispatchEvent(event);
	return event;
}

/* ================= ① bundle 形态与导出 ================= */

test("bundle registers under the package name and exposes the client plugin shape", () => {
	const { mod, id } = loadPlugin();
	assert.equal(id, "dsh-session-search");
	assert.equal(typeof mod.apply, "function");
	assert.deepEqual(Array.from(mod.inject), ["slots", "locale"]);
	assert.equal(typeof mod.__test, "object");
});

/* ================= ② 匹配核心 ================= */

test("literal matching ignores case and keeps the literal meaning of regex characters", () => {
	const { test: T } = loadPlugin();
	assert.deepEqual(
		Array.from(T.findIndices("Foo foo FOO", "foo"), (hit) => hit.index),
		[0, 4, 8],
	);
	const zh = "会话内容在这里，内容很关键";
	assert.deepEqual(
		Array.from(T.findIndices(zh, "内容"), (hit) => zh.slice(hit.index, hit.index + hit.length)),
		["内容", "内容"],
	);
	assert.deepEqual(Array.from(T.findIndices("a+b(c) a+b", "a+b"), (hit) => hit.index), [0, 7]);
	assert.equal(T.findIndices("anything", "").length, 0);
	assert.equal(T.normalizeQuery("  beta  "), "beta");
	assert.equal(T.escapeRegExp("a+b(c)"), "a\\+b\\(c\\)");
});

test("text collection separates block boundaries but joins inline runs", () => {
	const { test: T } = loadPlugin();
	const root = new FakeElement("div");
	root.setAttribute("data-chat-flow", "");

	const p1 = new FakeElement("p");
	p1.appendChild(new FakeText("Hello"));
	const p2 = new FakeElement("p");
	p2.appendChild(new FakeText("World"));
	const inline = new FakeElement("p");
	inline.appendChild(new FakeText("Foo"));
	const bold = new FakeElement("b");
	bold.appendChild(new FakeText("bar"));
	inline.appendChild(bold);
	root.appendChild(p1);
	root.appendChild(p2);
	root.appendChild(inline);

	const index = T.collectTextIndex(root);

	// 跨段落不产生假命中
	assert.equal(T.findSegments(index.text, "loWo", index.parts).length, 0);
	assert.equal(T.findSegments(index.text, "Hello", index.parts).length, 1);
	// 行内加粗可以跨节点命中
	const inlineHits = T.findSegments(index.text, "oob", index.parts);
	assert.equal(inlineHits.length, 1);
	assert.equal(inlineHits[0].startNode.nodeValue, "Foo");
	assert.equal(inlineHits[0].startOffset, 1);
	assert.equal(inlineHits[0].endNode.nodeValue, "bar");
	assert.equal(inlineHits[0].endOffset, 1);
});

test("collapsed content is searchable while plainly hidden subtrees are not", () => {
	const { test: T } = loadPlugin();
	const root = new FakeElement("div");

	const plain = new FakeElement("div");
	plain.setAttribute("hidden", "");
	plain.appendChild(new FakeText("secret"));
	const folded = new FakeElement("div");
	folded.setAttribute("hidden", "until-found");
	folded.appendChild(new FakeText("folded"));
	const own = new FakeElement("div");
	own.setAttribute("data-dsh-session-search", "");
	own.appendChild(new FakeText("toolbar"));
	const sr = new FakeElement("span");
	sr.classList.add("sr-only");
	sr.appendChild(new FakeText("only-for-screen-readers"));

	root.appendChild(plain);
	root.appendChild(folded);
	root.appendChild(own);
	root.appendChild(sr);

	const index = T.collectTextIndex(root);
	assert.equal(T.findSegments(index.text, "secret", index.parts).length, 0);
	assert.equal(T.findSegments(index.text, "folded", index.parts).length, 1);
	assert.equal(T.findSegments(index.text, "toolbar", index.parts).length, 0);
	assert.equal(T.findSegments(index.text, "only-for", index.parts).length, 0);
});

test("navigation wraps in both directions", () => {
	const { test: T } = loadPlugin();
	assert.equal(T.wrapIndex(-1, 3), 2);
	assert.equal(T.wrapIndex(3, 3), 0);
	assert.equal(T.wrapIndex(5, 0), -1);
	assert.equal(T.resolveTargetIndex(-1, "next", 3), 0);
	assert.equal(T.resolveTargetIndex(0, "prev", 3), 2);
	assert.equal(T.resolveTargetIndex(-1, "first", 3), 0);
	assert.equal(T.resolveTargetIndex(-1, "last", 3), 2);
	assert.equal(T.resolveTargetIndex(-1, "next", 0), -1);
});

/* ================= ③ 插件入口 ================= */

function makeCtx() {
	const record = { registers: [], injected: [], effects: [], registered: null };
	const slots = {
		inject(slot, callback) {
			record.injected.push(slot);
			return callback();
		},
		register(options, component) {
			record.registers.push({ options, component });
			return () => {};
		},
	};
	const locale = {
		register(ns, dicts) {
			record.registered = { ns, dicts };
			return () => {};
		},
		bind() {
			return (key) => "T:" + key;
		},
		subscribe() {
			return () => {};
		},
	};
	const ctx = {
		get(name) {
			return name === "slots" ? slots : undefined;
		},
		locale,
		effect(callback) {
			record.effects.push(callback());
			return () => {};
		},
	};
	return { ctx, record };
}

test("apply registers the seat in the session header utilities slot", () => {
	const { mod } = loadPlugin();
	const { ctx, record } = makeCtx();
	mod.apply(ctx);
	assert.deepEqual(record.injected, ["conversation.session.header.utilities"]);
	assert.equal(record.registers.length, 1);
	assert.equal(record.registers[0].options.name, "conversation.session.header.utilities");
	assert.equal(record.registers[0].options.id, "dsh-session-search");
	assert.equal(typeof record.registers[0].component, "function");
	assert.equal(record.registered.ns, "sessionSearch");
	assert.ok(record.registered.dicts.zh.label.length > 0);
	assert.ok(record.registered.dicts.en.label.length > 0);
});

/* ================= ④⑤ 落点与交互 ================= */

function makeChat() {
	const root = new FakeElement("div");
	root.setAttribute("data-chat-flow", "");
	const row1 = new FakeElement("div");
	row1.appendChild(new FakeText("alpha beta"));
	const row2 = new FakeElement("div");
	row2.appendChild(new FakeText("beta gamma"));
	const folded = new FakeElement("div");
	folded.setAttribute("hidden", "until-found");
	const foldedText = new FakeText("beta delta");
	folded.appendChild(foldedText);
	root.appendChild(row1);
	root.appendChild(row2);
	root.appendChild(folded);
	return { root, row1, row2, folded, foldedText };
}

function mountController() {
	const { mod, doc } = loadPlugin();
	const chat = makeChat();
	doc.setSelector("[data-chat-flow]", chat.root);
	const host = new FakeElement("span");
	host.className = "dss-host";
	const controller = mod.__test.createSearchController({ sessionId: "s1", t: (key) => key, host });
	return { controller, doc, chat, host };
}

test("the seat renders a host span and the controller mounts the pill inside it", () => {
	const { mod, doc, react } = loadPlugin();
	const chat = makeChat();
	doc.setSelector("[data-chat-flow]", chat.root);
	const seat = mod.__test.makeSeat({ t: (key) => key, locale: undefined });
	const element = seat({ sessionId: "s1" });
	assert.equal(element.type, "span");
	assert.equal(element.props.className, "dss-host");
	assert.equal(typeof element.props.ref, "object");

	// React 真实挂载顺序：先分配 ref，再跑 effect。
	const host = new FakeElement("span");
	react.refs.at(-1).current = host;
	const cleanups = react.flush();
	assert.equal(host.lastChild.className, "dss-pill");
	assert.ok(host.lastChild.classList.contains("dss-pill"));

	// 通过真实座位路径也能搜索：输入 + Enter → 计数出现
	const pill = host.lastChild;
	const input = pill.childNodes[1];
	input.value = "beta";
	fire(input, "keydown", { key: "Enter", shiftKey: false });
	assert.equal(pill.childNodes[2].textContent, "1/3");

	cleanups[0]();
	assert.equal(host.childNodes.length, 0, "destroy removes the pill from the host");
});

test("the registration is ordered last inside the header utilities slot", () => {
	const { mod } = loadPlugin();
	const { ctx, record } = makeCtx();
	mod.apply(ctx);
	assert.equal(record.registers[0].options.order, 100);
});

test("Enter counts, moves with wrap-around, and reveals folded content", async () => {
	const { controller, chat } = mountController();
	const { input, count, state } = controller;

	assert.equal(count.textContent, "");
	input.value = "beta";
	fire(input, "keydown", { key: "Enter", shiftKey: false });
	assert.equal(state.matches.length, 3);
	assert.equal(count.textContent, "1/3");

	let revealed = false;
	chat.folded.addEventListener("beforematch", () => {
		revealed = true;
	});

	fire(input, "keydown", { key: "Enter", shiftKey: false });
	assert.equal(count.textContent, "2/3");
	fire(input, "keydown", { key: "Enter", shiftKey: false });
	assert.equal(count.textContent, "3/3");
	assert.equal(revealed, true, "folded region receives beforematch");

	// 环绕回第一条
	fire(input, "keydown", { key: "Enter", shiftKey: false });
	assert.equal(count.textContent, "1/3");
	// Shift+Enter 反向环绕到最后一条
	fire(input, "keydown", { key: "Enter", shiftKey: true });
	assert.equal(count.textContent, "3/3");

	await new Promise((resolve) => setTimeout(resolve, 140));
	const scrolled = chat.folded.scrollCount + chat.row1.scrollCount + chat.row2.scrollCount;
	assert.ok(scrolled > 0, "jump scrolled the transcript");

	controller.destroy();
});

test("editing the query drops stale highlights; clear resets the pill", () => {
	const { controller } = mountController();
	const { input, count } = controller;

	input.value = "beta";
	fire(input, "keydown", { key: "Enter", shiftKey: false });
	assert.equal(count.textContent, "1/3");
	assert.ok(controller.pill.classList.contains("is-active"));

	input.value = "beta g";
	fire(input, "input", {});
	assert.equal(count.textContent, "");
	assert.equal(controller.state.matches.length, 0);
	assert.ok(!controller.pill.classList.contains("is-active"));

	fire(input, "keydown", { key: "Enter", shiftKey: false });
	assert.equal(count.textContent, "1/1");

	const clear = controller.pill.childNodes.at(-1);
	clear.dispatchEvent(new FakeEvent("click"));
	assert.equal(input.value, "");
	assert.equal(count.textContent, "");
	controller.destroy();
});

test("Escape clears the field without leaving matches behind", () => {
	const { controller } = mountController();
	const { input, count } = controller;
	input.value = "alpha";
	fire(input, "keydown", { key: "Enter", shiftKey: false });
	assert.equal(count.textContent, "1/1");
	fire(input, "keydown", { key: "Escape" });
	assert.equal(input.value, "");
	assert.equal(controller.state.matches.length, 0);
	assert.equal(count.textContent, "");
	controller.destroy();
});

test("IME composition Enter does not start a search", () => {
	const { controller } = mountController();
	const { input } = controller;
	input.value = "beta";
	fire(input, "keydown", { key: "Enter", isComposing: true });
	assert.equal(controller.state.matches.length, 0);
	controller.destroy();
});

test("clicking the pill chrome focuses the input", () => {
	const { controller } = mountController();
	const { input, pill } = controller;
	pill.dispatchEvent(new FakeEvent("click"));
	assert.equal(input.focusCount, 1);
	controller.destroy();
});

test("destroy removes the pill from its host", () => {
	const { controller, host } = mountController();
	assert.equal(host.lastChild, controller.pill);
	controller.destroy();
	assert.equal(host.childNodes.includes(controller.pill), false);
});

// `run.mjs --stacks javascriptcore` (#1688): added to the page before anything else, in Chromium only.
// It makes React's element stacks read the way JavaScriptCore (Safari, the desktop app's window) prints them,
// so the part of the React 19 lookup that only that engine reaches can be run where WebKit is not installed.
// It is an imitation of two things, not WebKit: a WebKit run (`--browser webkit`) is still the measurement.
//
// 1. The format: `name@url:line:column` lines with no header, the first frame (React's `exports.jsxDEV =
//    function`) without a name, and the column at the "(" of the call.
// 2. Proper tail calls: a frame whose call is written `return f(` or `=> f(` is left out, as JavaScriptCore
//    leaves it out in strict code. Whether a call is written that way is read from the script's text
//    (one synchronous request per URL). React's own scripts and Inspa's wrapper are kept as they are:
//    the wrapper makes no tail call, and what React's frames below the JSX look like does not matter.
// Every other error keeps V8's format. A classic script, not a module: Playwright adds it as text.
(() => {
  const texts = new Map();
  const linesOf = (url) => {
    if (!texts.has(url)) {
      let lines = null;
      try {
        const request = new XMLHttpRequest();
        request.open("GET", url, false);
        request.send();
        if (request.status === 200) lines = request.responseText.split("\n");
      } catch {
        // no text: the frame is kept
      }
      texts.set(url, lines);
    }
    return texts.get(url);
  };
  const stats = (window.__inspaJscStacks = { stacks: 0, dropped: 0 });
  Error.prepareStackTrace = (error, sites) => {
    if (!error || error.message !== "react-stack-top-frame") return `${error}\n${sites.map((site) => `    at ${site}`).join("\n")}`;
    stats.stacks++;
    const out = [];
    sites.forEach((site, i) => {
      const url = site.getFileName();
      const name = site.getFunctionName() || "";
      if (site.isNative() || !url) return void out.push(`${site.getMethodName() || name}@[native code]`);
      const line = site.getLineNumber();
      let column = site.getColumnNumber();
      let tailCall = false;
      if (i > 0 && /^https?:/.test(url)) {
        const text = linesOf(url)?.[line - 1];
        if (typeof text === "string") {
          tailCall = /(?:\breturn|=>)\s*(?:\/\*[^*]*\*\/\s*)?$/.test(text.slice(0, column - 1)) && !/react-dom|react_|\/__inspa\//.test(url);
          const paren = text.indexOf("(", column - 1);
          if (paren >= 0) column = paren + 1;
        }
      }
      if (tailCall) return void stats.dropped++;
      out.push(`${i === 0 || name === "<anonymous>" ? "" : name.replace(/^(Object|exports)\./, "")}@${url}:${line}:${column}`);
    });
    return out.join("\n");
  };
})();

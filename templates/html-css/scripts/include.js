/*
 * <html-include src="components/x.html" data-title="…"> puts a partial into the page when it loads.
 * No build step: any static server (inspa, `npx serve`, GitHub Pages) runs it as it is.
 * `{{title}}` in the partial is replaced by the include's `data-title` (text only, escaped);
 * a placeholder with no value becomes empty. Partials may include other partials.
 */
const escape = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

class HtmlInclude extends HTMLElement {
  async connectedCallback() {
    const src = this.getAttribute("src");
    if (!src) return;
    const res = await fetch(new URL(src, document.baseURI));
    if (!res.ok) {
      this.textContent = `Missing partial: ${src}`;
      return;
    }
    const values = {};
    for (const { name, value } of this.attributes) if (name.startsWith("data-")) values[name.slice(5)] = escape(value);
    const html = (await res.text()).replace(/\{\{\s*([\w-]+)\s*\}\}/g, (_, key) => values[key] ?? "");
    const template = document.createElement("template");
    template.innerHTML = html;
    this.replaceWith(template.content);
  }
}

customElements.define("html-include", HtmlInclude);

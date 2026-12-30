// Lightweight lexical colors for bounded previews and completed Markdown fences.
// The native preview and the Markdown writer retain ownership of the source text.
const desktopSyntax = (() => {
  const doubleQuoted = /"(?:\\[\s\S]|[^"\\\r\n])*"?/.source;
  const singleQuoted = /'(?:\\[\s\S]|[^'\\\r\n])*'?/.source;
  const cComment = /\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)/.source;
  const hashComment = /#[^\r\n]*/.source;
  const words = /[A-Za-z_$][\w$]*/.source;
  const number = /\b(?:0x[\da-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b/.source;
  const languages = new Map();

  function register(names, comments, strings, keywords) {
    const parts = [];
    if (comments) parts.push("(?<comment>" + comments + ")");
    parts.push("(?<string>" + strings.join("|") + ")", "(?<number>" + number + ")", words);
    const grammar = {pattern:new RegExp(parts.join("|"), "g"), keywords:new Set(keywords.split(" "))};
    for (const name of names.split(" ")) languages.set(name, grammar);
  }
  const common = "break case catch class const continue default do else enum false for if import new return switch throw true try void while";
  register("js jsx mjs cjs javascript ts tsx mts cts typescript", cComment,
    [doubleQuoted, singleQuoted, /\x60(?:\\[\s\S]|[^\x60\\])*\x60?/.source],
    common + " as async await boolean constructor declare delete export extends finally from function implements in instanceof interface keyof let never null number of private protected public readonly satisfies static string super this type typeof undefined unknown var yield");
  register("c h cpp c++ cxx cc hpp hxx cs csharp java kotlin kt go rs rust swift", cComment,
    [doubleQuoted, singleQuoted],
    common + " abstract auto bool boolean char def double extends float fn func impl include int interface let match mut namespace nil null nullptr package private protected pub public static string struct this trait unsigned use using var virtual");
  register("py python", hashComment,
    [/"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)/.source, doubleQuoted, singleQuoted],
    "and as assert async await break case class continue def del elif else except False finally for from global if import in is lambda match None nonlocal not or pass raise return True try while with yield");
  register("json", "", [doubleQuoted], "true false null");
  register("jsonc", cComment, [doubleQuoted], "true false null");

  // Keep unknown formats and very large/dense snippets on the normal plain-text path.
  function paint(node, text, language) {
    const grammar = languages.get(language.toLowerCase());
    if (!grammar || !text || text.length > 65536) return false;
    const fragment = document.createDocumentFragment();
    let end = 0, tokens = 0;
    for (const match of text.matchAll(grammar.pattern)) {
      const {comment, string, number} = match.groups;
      const kind = comment ? "comment" : string ? "string" : number ? "number" :
        grammar.keywords.has(match[0]) ? "keyword" : "";
      if (!kind) continue;
      if (++tokens > 4096) return false;
      if (match.index > end) fragment.append(text.slice(end, match.index));
      const span = document.createElement("span");
      span.className = "syntax-" + kind;
      span.textContent = match[0];
      fragment.append(span);
      end = match.index + match[0].length;
    }
    if (!tokens) return false;
    if (end < text.length) fragment.append(text.slice(end));
    node.replaceChildren(fragment);
    return true;
  }
  // Tokenize before splitting at a hit. For example, the 001 in gauge001
  // belongs to the identifier even when only "gauge" is a match.
  function slices(text,language) {
    const tokens=document.createDocumentFragment();
    if (!paint(tokens,text,language)) tokens.append(text);
    let current=tokens.firstChild, offset=0;
    // Read ordered, non-overlapping slices with one navigation mark per hit.
    return (node,start=0,end=text.length)=>{
      while (current && offset<end) {
        const next=offset+current.textContent.length;
        if (next>start) {
          const part=current.cloneNode(false);
          part.textContent=current.textContent.slice(Math.max(0,start-offset),end-offset);
          node.append(part);
        }
        if (next>end) break;
        offset=next;
        current=current.nextSibling;
      }
    };
  }
  return {paint,slices};
})();

/**
 * Transparent zero-dependency LLM token estimators.
 * Reports BOTH standard `chars / 4` and a BPE-style word/punctuation/HTML-tag approximation.
 */

export function measurePayload(text) {
  const s = typeof text === "string" ? text : JSON.stringify(text ?? "");
  const bytes = Buffer.byteLength(s, "utf8");
  const chars = s.length;
  const charsDiv4 = Math.max(1, Math.round(chars / 4));

  // BPE-style estimator: words (~1.3 tokens for long words), numbers, HTML/JSON punctuation & symbols
  let bpeTokens = 0;
  const matches = s.match(/[A-Za-z0-9_]+|[\u0600-\u06FF\u4E00-\u9FFF]+|[^\sA-Za-z0-9_]/g);
  if (matches) {
    for (const m of matches) {
      if (m.length <= 4) bpeTokens += 1;
      else bpeTokens += Math.ceil(m.length / 4.2);
    }
  } else {
    bpeTokens = charsDiv4;
  }

  return {
    bytes,
    chars,
    tokensChars4: charsDiv4,
    tokensBpe: Math.max(1, bpeTokens),
  };
}

export function extractMcpContentText(mcpResult) {
  if (!mcpResult) return "";
  if (typeof mcpResult === "string") return mcpResult;
  if (Array.isArray(mcpResult.content)) {
    return mcpResult.content
      .map((block) => {
        if (!block) return "";
        if (block.type === "text" && typeof block.text === "string") return block.text;
        if (block.type === "image" && typeof block.data === "string") return `[IMAGE:${block.data.length}b]`;
        return JSON.stringify(block);
      })
      .join("\n");
  }
  return JSON.stringify(mcpResult);
}

// Report the first span requiring inspection. Preserve the evidence verbatim.
export function inspectAgreementText(text: string) {
  const candidates = text.matchAll(/[\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]|[ \t]{32,}/gu);
  for (const match of candidates) {
    if (match[0].length > 1 && !/(?: *\t){4}/y.test(match[0])) continue;
    const span = match[0];
    return {
      offset: match.index,
      marker: span.length === 1 ? "U+" + span.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0") : "mixed spaces and tabs",
    };
  }
  return null;
}

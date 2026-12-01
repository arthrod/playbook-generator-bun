import { Hono } from "hono";
import { analyzeObfuscatedTemplate, listObfuscatedTemplates } from "../src/obfuscation/templates";

export const inspection = new Hono();
inspection.get("/obfuscation/inspection", c => {
  const cases = listObfuscatedTemplates().map(template => {
    const result = analyzeObfuscatedTemplate(template.id);
    if (!result) throw Error("Missing source analysis");
    return {
      id: template.id, title: template.agreementType + " · " + template.techniqueLabel.split(" (")[0], agreementType: template.agreementType,
      technique: template.technique, techniqueLabel: template.techniqueLabel.split(" (")[0], severity: template.severity,
      visibleText: template.humanVisibleText, legalRisk: template.legalRisk,
      findings: result.findingCount, search: template.naiveSearchQuery,
      exactMatch: result.naiveSearchMatched, normalizedMatch: result.normalizedSearchMatched,
    };
  });
  return c.json({cases});
});

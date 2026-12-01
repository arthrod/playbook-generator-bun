UPDATE playbooks_v2
SET payload = json_set(payload, '$.brief.notes', 'Review from the disclosing party’s perspective.',
  '$.summary', 'Mutual NDA negotiating positions. Use the source quotations to check each negotiating position.')
WHERE family_id = 'demo-sample-nda' AND version = 1;

// Test child for pdf.ts: answers with a key the schema does not know. The parent must refuse the answer.
process.stdout.write(
  JSON.stringify({ ok: true, model: { format: 'pdf', items: [], iban: 'DE89370400440532013000' } }),
);

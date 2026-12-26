import { ruleText, type RuleText } from '../review/rule-texts';

// Plain words for the rules a received invoice most often breaks: core's texts first (the arithmetic and VAT
// rules), then the mandatory fields and the German XRechnung rules, which our own invoices cannot break and core
// therefore does not implement. A rule without a text shows its id and the validator's own words.

const need = (de: string, en: string): RuleText => ({ de, en });

const INCOMING: Readonly<Record<string, RuleText>> = {
  'BR-01': need(
    'Die Angabe des Profils (BT-24) fehlt.',
    'The specification identifier (BT-24) is missing.',
  ),
  'BR-02': need('Die Rechnungsnummer fehlt.', 'The invoice number is missing.'),
  'BR-03': need('Das Rechnungsdatum fehlt.', 'The invoice date is missing.'),
  'BR-04': need('Die Rechnungsart fehlt.', 'The invoice type code is missing.'),
  'BR-05': need('Die Währung fehlt.', 'The currency is missing.'),
  'BR-06': need('Der Name des Verkäufers fehlt.', 'The seller name is missing.'),
  'BR-07': need('Der Name des Käufers fehlt.', 'The buyer name is missing.'),
  'BR-08': need('Die Anschrift des Verkäufers fehlt.', 'The seller address is missing.'),
  'BR-09': need('Das Land des Verkäufers fehlt.', 'The seller country is missing.'),
  'BR-10': need('Die Anschrift des Käufers fehlt.', 'The buyer address is missing.'),
  'BR-11': need('Das Land des Käufers fehlt.', 'The buyer country is missing.'),
  'BR-16': need('Die Rechnung hat keine Position.', 'The invoice has no line.'),
  'BR-CO-25': need(
    'Es ist ein Betrag zu zahlen, aber weder Fälligkeit noch Zahlungsbedingungen sind angegeben.',
    'An amount is due, but neither a due date nor payment terms are given.',
  ),
  'BR-DE-2': need('Die Kontaktangaben des Verkäufers fehlen.', 'The seller contact is missing.'),
  'BR-DE-3': need('Der Ort des Verkäufers fehlt.', 'The seller city is missing.'),
  'BR-DE-4': need('Die Postleitzahl des Verkäufers fehlt.', 'The seller post code is missing.'),
  'BR-DE-5': need(
    'Die Kontaktstelle des Verkäufers fehlt.',
    'The seller contact point is missing.',
  ),
  'BR-DE-6': need(
    'Die Telefonnummer des Verkäufers fehlt.',
    'The seller telephone number is missing.',
  ),
  'BR-DE-7': need(
    'Die E-Mail-Adresse des Verkäufers fehlt.',
    'The seller email address is missing.',
  ),
  'BR-DE-8': need('Der Ort des Käufers fehlt.', 'The buyer city is missing.'),
  'BR-DE-9': need('Die Postleitzahl des Käufers fehlt.', 'The buyer post code is missing.'),
  'BR-DE-10': need('Der Ort der Lieferanschrift fehlt.', 'The delivery city is missing.'),
  'BR-DE-11': need(
    'Die Postleitzahl der Lieferanschrift fehlt.',
    'The delivery post code is missing.',
  ),
  'BR-DE-15': need(
    'Die Leitweg-ID bzw. Käuferreferenz (BT-10) fehlt.',
    'The buyer reference (BT-10) is missing.',
  ),
  'BR-DE-18': need(
    'Die Skonto-Angaben haben nicht das vorgeschriebene Format.',
    'The Skonto terms do not have the required format.',
  ),
};

export const incomingRuleText = (ruleId: string): RuleText | undefined =>
  ruleText(ruleId) ?? INCOMING[ruleId];

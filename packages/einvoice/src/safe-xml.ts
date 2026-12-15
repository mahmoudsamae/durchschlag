import { SaxesParser, type SaxesTagNS } from 'saxes';

// A small, hardened XML reader for documents that come back from services (KoSIT reports) and for our own output in
// tests. saxes is a non-validating parser: it never loads a DTD and never fetches an external resource. On top of
// that, any document type declaration is refused outright, so internal entity definitions (billion laughs) and
// external entities (XXE) cannot even be declared. Only the five predefined entities and character references are
// expanded. Size, depth and element count are capped.

export interface XmlElement {
  /** Local name, without prefix. */
  readonly name: string;
  /** Namespace URI ('' if none). */
  readonly uri: string;
  /** Attributes by local name (namespace-qualified attributes are rare in our inputs and keep their local name). */
  readonly attributes: Readonly<Record<string, string>>;
  readonly children: XmlElement[];
  /** Concatenated character data directly inside this element. */
  text: string;
}

export interface XmlParseError {
  readonly kind: 'xml-parse';
  readonly message: string;
}

export interface XmlLimits {
  readonly maxChars: number;
  readonly maxDepth: number;
  readonly maxElements: number;
}

export const DEFAULT_XML_LIMITS: XmlLimits = {
  maxChars: 10 * 1024 * 1024,
  maxDepth: 64,
  maxElements: 200_000,
};

class Refused extends Error {}

export function parseXml(
  text: string,
  limits: XmlLimits = DEFAULT_XML_LIMITS,
): { ok: true; value: XmlElement } | { ok: false; error: XmlParseError } {
  const fail = (message: string) => ({
    ok: false as const,
    error: { kind: 'xml-parse' as const, message },
  });
  if (text.length > limits.maxChars)
    return fail(`document exceeds ${String(limits.maxChars)} characters`);

  const parser = new SaxesParser({ xmlns: true, position: false });
  const stack: XmlElement[] = [];
  let root: XmlElement | undefined;
  let count = 0;

  parser.on('doctype', () => {
    throw new Refused('document type declarations are not accepted');
  });
  parser.on('opentag', (tag: SaxesTagNS) => {
    count += 1;
    if (count > limits.maxElements) throw new Refused('too many elements');
    if (stack.length >= limits.maxDepth) throw new Refused('document nested too deeply');
    const attributes: Record<string, string> = {};
    for (const attr of Object.values(tag.attributes)) {
      if (attr.prefix === 'xmlns' || attr.name === 'xmlns') continue;
      attributes[attr.local] = attr.value;
    }
    const element: XmlElement = {
      name: tag.local,
      uri: tag.uri,
      attributes,
      children: [],
      text: '',
    };
    const parent = stack.at(-1);
    if (parent) parent.children.push(element);
    else root = element;
    stack.push(element);
  });
  parser.on('text', (t) => {
    const current = stack.at(-1);
    if (current) current.text += t;
  });
  parser.on('cdata', (t) => {
    const current = stack.at(-1);
    if (current) current.text += t;
  });
  parser.on('closetag', () => {
    stack.pop();
  });

  try {
    parser.write(text).close();
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
  return root === undefined ? fail('no root element') : { ok: true, value: root };
}

/** Depth-first search for elements by local name (and namespace URI, if given). */
export function findAll(root: XmlElement, name: string, uri?: string): XmlElement[] {
  const out: XmlElement[] = [];
  const visit = (e: XmlElement): void => {
    if (e.name === name && (uri === undefined || e.uri === uri)) out.push(e);
    for (const c of e.children) visit(c);
  };
  visit(root);
  return out;
}

/** First element at a path of local names below `root`, e.g. `['ExchangedDocumentContext', 'GuidelineSpecifiedDocumentContextParameter', 'ID']`. */
export function at(root: XmlElement, path: readonly string[]): XmlElement | undefined {
  let current: XmlElement | undefined = root;
  for (const name of path) {
    current = current.children.find((c) => c.name === name);
    if (current === undefined) return undefined;
  }
  return current;
}

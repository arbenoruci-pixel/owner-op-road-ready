import {evidenceFor} from './input.js';
import {normalizeValue} from './profiles.js';

// These are display strings only. A heading or subject is never a filing kind.
const titleLabel = /^(?:document\s+title|title|subject|re|regarding)\s*:\s*(\S.*?)\s*$/iu;
const issuerLabel = /^(?:issued\s+by|issuer|issuing\s+(?:company|authority|organization)|prepared\s+by)\s*:\s*(\S.*?)\s*$/iu;
const dateLabel = /^(document date|date of issue|date issued|issue date|issued on|issued|date)\s*(?::\s*|\s+)(\S.*?)\s*$/iu;
const referenceRow = /(?:\s+(?:no\.?|number|id|ref(?:erence)?\.?)\s*[:#]?\s*[-\w]*\d|\s*#\s*[\w-]*\d)/iu;
const documentNoun = /\b(?:addendum|advisory|agreement|agenda|application|authorization|bill|bill of lading|bulletin|certificate|certification|checklist|confirmation|contract|declaration|estimate|invoice|itinerary|lease|letter|license|manifest|memo|memorandum|minutes|notice|order|pass|permit|plan|policy|proposal|quotation|receipt|renewal|report|request|reservation|schedule|statement|summary|ticket|waiver|warranty)\b/iu;
const namedHeading = new RegExp('^' + documentNoun.source + '|' + documentNoun.source + '$','iu');
const boilerplate = /^(?:page\b|table of contents\b|(?:section|item|article|appendix|attachment)\s+(?:\d|[A-Z]\b)|terms(?: and conditions)?$|instructions?$|details?$|summary$|total\b|balance\b|thank you\b|bill to\b|ship to\b|(?:company|document|date|address|phone|description|quantity|amount|signature|customer|account|contact|information)$)/iu;
const bodyStart = /^(?:i|we|you|your|our|this|that|these|those|the following|by signing|please|dear|see|refer|attach(?:ed)?|enclosed|pursuant|under the|there is)\b/iu;
const businessName = /\b(?:llc|ltd|inc|corp|corporation|company|co|pllc|gmbh)\.?$/iu;
const metadata = /https?:\/\/|www\.|\S+@\S+|\.(?:pdf|jpe?g|png|heic|tiff?)\b|^[-+]?[\d(]|[\u0000-\u001F\u007F-\u009F\uFFFD]/iu;
const nonDocumentRead = /(?:^|[-_: ])(?:barcode|detail|crop|region|filename|file-name|metadata|model|ai)(?:$|[-_: ])/iu;
const keyOf = value => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();

function readableWords(text) {
  if (!text || /[\u0000-\u0008\u000E-\u001F\u007F-\u009F\uFFFD]/u.test(text)) return [];
  const words = text.match(/\p{L}[\p{L}\p{M}'’-]*/gu) || [];
  const real = words.filter(word => word.length > 1 && !/(.)\1{3}/iu.test(word));
  if (!real.length || real.join('').length < text.trim().length * .38) return [];
  // A long run of ASCII consonants is typical of a damaged text layer or barcode.
  if (real.every(word => /^[b-df-hj-np-tv-xz]{4,}$/iu.test(word))) return [];
  return real;
}

function goodValue(value) {
  return value.length >= 3 && value.length <= 110 && !metadata.test(value)
    && !boilerplate.test(value) && readableWords(value).length > 0;
}

function headingRank(text, line, typicalHeight) {
  if (!goodValue(text) || text.length > 85 || text.split(/\s+/u).length > 11
      || /[:;@!?=]|[,.]$/u.test(text) || bodyStart.test(text) || businessName.test(text) || referenceRow.test(text)) return 0;
  // An unfamiliar heading may be any subject or language. Visual hierarchy must
  // support it if its wording gives us no evidence that this is a document name.
  const prominent = line.box && line.box.y < .27 && typicalHeight && line.box.height >= 1.25 * typicalHeight;
  const clause = /\b(?:must|shall|should|will|requires?|expires?|is|are|was|were|has been|have been)\b/iu.test(text);
  if (clause) return 0;
  if (namedHeading.test(text) || prominent && documentNoun.test(text)) return 2;
  return prominent && readableWords(text).length >= 2 ? 1 : 0;
}

function sourceRead(page, observation) {
  if (nonDocumentRead.test(observation.id) || nonDocumentRead.test(observation.source)) return null;
  const lines = observation.lines.filter(line => line.text.trim());
  const heights = lines.slice(0,60).map(line => line.box?.height).filter(Boolean).sort((a,b) => a-b);
  const typicalHeight = heights.length >= 3 ? heights[Math.floor(heights.length / 2)] : 0;
  const native = observation.source === 'pdf-text-layer';
  let title = null, issuer = null, excerpt = null;
  const dates = [];
  let readable = false;
  const header = lines.filter(line => !line.box || line.box.y < .4).slice(0,10);
  for (const [index, line] of header.entries()) {
    if (line.confidence != null && line.confidence < .72) continue;
    const text = line.text.trim();
    const labelled = titleLabel.exec(text);
    const value = labelled?.[1] || text;
    const rank = labelled ? (goodValue(value) ? 3 : 0) : headingRank(value,line,typicalHeight);
    if (rank && (!title || rank > title.rank)) {
      const start = line.text.lastIndexOf(value);
      title = {rank, index, evidence:evidenceFor(page,observation,line,start,start+value.length), native};
    }
    const dated = dateLabel.exec(text);
    if (dated && normalizeValue('date',dated[2]).value) {
      const value = dated[2], start = line.text.lastIndexOf(value);
      dates.push({rank:dated[1].toLowerCase() === 'date' ? 1 : 2,index,native,
        evidence:evidenceFor(page,observation,line,start,start+value.length)});
    }
    const by = issuerLabel.exec(text)?.[1];
    if (by && !issuer && goodValue(by)) {
      const start = line.text.lastIndexOf(by);
      issuer = {rank:1, index, evidence:evidenceFor(page,observation,line,start,start+by.length), native};
    }
  }
  for (const line of lines) {
    if (line.confidence != null && line.confidence < .6) continue;
    const text = line.text.trim();
    const words = readableWords(text);
    if (words.length < 2 && !(words[0] && /[\p{Script=Han}\p{Script=Thai}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(words[0]) && words[0].length >= 4)) continue;
    if (metadata.test(text) || boilerplate.test(text) || titleLabel.test(text) || issuerLabel.test(text)) continue;
    readable = true;
    if (words.length < 3 || text === title?.evidence.quote) continue;
    const space = text.lastIndexOf(' ',160);
    const quote = text.length > 160 ? text.slice(0, space > 80 ? space : 160) : text;
    const start = line.text.indexOf(quote);
    excerpt = {rank:1,index:0,native,evidence:evidenceFor(page,observation,line,start,start+quote.length)};
    break;
  }
  return {title,issuer,dates,excerpt,readable:readable || !!(title || issuer)};
}

function supported(candidates) {
  if (!candidates.length) return null;
  const ordered = candidates.sort((a,b) => b.rank-a.rank || Number(b.native)-Number(a.native)
    || Number(!!b.evidence.box)-Number(!!a.evidence.box) || a.index-b.index);
  const first = ordered[0];
  // Divergent full-page reads at the same evidence tier require human review.
  if (ordered.some(other => other.rank === first.rank && keyOf(other.evidence.quote) !== keyOf(first.evidence.quote))) return null;
  return first.evidence;
}

export function describeReaderDocument(pages) {
  let titleEvidence = null, issuerEvidence = null, dateEvidence = null, excerptEvidence = null, legibility = 'unreadable';
  for (const page of pages) {
    const reads = page.observations.map(observation => sourceRead(page,observation)).filter(Boolean);
    if (!reads.some(read => read.readable)) continue;
    if (legibility === 'unreadable') {
      legibility = 'readable';
      titleEvidence = supported(reads.map(read => read.title).filter(Boolean));
      issuerEvidence = supported(reads.map(read => read.issuer).filter(Boolean));
      dateEvidence = supported(reads.flatMap(read => read.dates));
    }
    if (!excerptEvidence) {
      const best = reads.filter(read => read.excerpt).sort((a,b) => Number(b.excerpt.native)-Number(a.excerpt.native))[0];
      excerptEvidence = best?.excerpt.evidence || null;
    }
  }
  return {title:titleEvidence?.quote || null, issuer:issuerEvidence?.quote || null, legibility,
    titleEvidence, issuerEvidence, date:dateEvidence?.quote || null, dateEvidence, excerpt:excerptEvidence?.quote || null, excerptEvidence};
}

// Derive the saved copy from the retained source group, including legacy reader
// results that predate descriptions. Do not persist a title supplied by a caller.
export function savedDocumentDescription(result, group) {
  return describeReaderDocument(result.pages.filter(page => group.pageIds.includes(page.id)));
}

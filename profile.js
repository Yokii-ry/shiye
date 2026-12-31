// Profiles contain literal labels only. Never evaluate code or patterns from a file.
import {validateCategories} from './categories.js';
const fields = ['codes','words','otherCodes','otherWords','priorityCodes',
  'exceptionsBefore','exceptionsAfter','notes','affixes'];
const validLabel = /^[\p{L}\p{N}\p{M} _-]{1,32}$/u;
function label(value) {
  if (typeof value !== 'string' || value !== value.trim() ||
      value !== value.normalize('NFKC') || !validLabel.test(value)) throw new Error('label');
  return value;
}
export function compileProfile(data) {
  const extended = data && Object.prototype.hasOwnProperty.call(data, 'categories');
  if (!data || Object.keys(data).length !== fields.length + 2 + Number(extended)) throw new Error('profile');
  const title = label(data.title), otherTitle = label(data.otherTitle);
  if (title.toLowerCase() === otherTitle.toLowerCase()) throw new Error('folders');
  const parts = {};
  for (const name of fields) {
    const values = data[name];
    if (!Array.isArray(values) || values.length < 1 || values.length > 32) throw new Error('terms');
    parts[name] = '(?:' + values.map(label).sort((a,b)=>b.length-a.length).join('|') + ')';
  }
  const {codes,words,otherCodes,otherWords,priorityCodes,exceptionsBefore,exceptionsAfter,notes,affixes} = parts;
  const left = '(?:^|[^a-z])', right = '(?![a-z])';
  const code = new RegExp(left + codes + right, 'i');
  const word = new RegExp(words, 'u');
  const exact = new RegExp('(?:^|[^\\p{L}\\p{M}\\p{N}_])' + words + '(?![\\p{L}\\p{M}\\p{N}_])', 'u');
  const other = new RegExp(otherWords + '|' + left + otherCodes + right, 'i');
  const competing = new RegExp(otherWords + '|' + left + priorityCodes + right, 'i');
  const exclude = new RegExp(exceptionsBefore + '\\s*(?:' + words + '|' + codes + right + ')|(?:' +
    words + '|' + left + codes + ')\\s*' + exceptionsAfter, 'i');
  const meta = new RegExp('^' + notes + '[+\\s、,，/\\-·]*$', 'iu');
  return {
    grouping: Object.freeze({title, otherTitle, editable:false, groupByDefault:true}),
    categories:extended ? validateCategories(data.categories,otherTitle) : [],
    affixes, competing, exclude,
    isNote: text => meta.test(text) || code.test(text) || other.test(text) || exact.test(text),
    markers(text, strict = false) {
      if (exclude.test(text)) return 2;
      const yes = code.test(text) || (strict ? exact : word).test(text);
      return (yes ? 1 : 0) | (other.test(text) ? 2 : 0);
    }
  };
}

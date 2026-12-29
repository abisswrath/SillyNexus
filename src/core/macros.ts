// {{user}} and {{char}}, the placeholders of SillyTavern cards. The app offers {{user}} too, so all texts go through here.
// {{user}} stays in a stored text wherever it can be filled in later: the player may choose the protagonist after importing.
import type { Character, Story } from './types.ts';

export interface MacroNames {
  /** The protagonist's name. Without one, {{user}} is the reader: "you". */
  user?: string;
  /** Who the text is about. Without a name, {{char}} stays as written. */
  char?: string;
  /** A third-person story never says "you": without a name it speaks of the protagonist. */
  thirdPerson?: boolean;
}

const USER = /\{\{\s*user\s*\}\}(['’]s\b)?/gi;
const CHAR = /\{\{\s*char\s*\}\}/gi;
const startsSentence = (before: string): boolean => !/[\p{L}\p{N}]/u.test(before) || /["“«]$/.test(before);

/** "You" takes the verb without its -s. Only words that are surely verbs: anything else, and other languages, stay as written. */
const VERBS = new Map<string, string>([
  ['is', 'are'], ['was', 'were'], ['has', 'have'], ["isn't", "aren't"], ["wasn't", "weren't"], ["hasn't", "haven't"], ["doesn't", "don't"],
  ...`accept agree answer approach arrive ask attend avoid awaken become begin believe belong board break bring buy call care carry catch
    chase choose climb close collapse come continue cook cross cry decide discover do drink drive drop eat encounter end enjoy enter
    escape explain explore face fall feel fight find finish follow forget get give go grab hate head hear help hide hire hold hope hug
    inherit invite join keep kiss knock know land laugh lead lean learn leave let lie like listen live look lose love make manage meet
    miss move need nod notice open own pass pay pick plan play prepare pull push put reach read realize receive refuse remember rent
    return run save say search see seem serve share show sit sleep smile speak spend stand stare start stay step stop struggle study
    stumble take talk teach tell think touch travel try turn use visit wait wake walk wander want watch wear win wish wonder work write`
    .split(/\s+/).map((v): [string, string] => [/[^aeiou]y$/.test(v) ? `${v.slice(0, -1)}ies` : /(?:s|sh|ch|x|o)$/.test(v) ? `${v}es` : `${v}s`, v]),
]);
const JOINS = /^(?:and|or|but|then|,)$/;
const CLAUSE = /^(?:as|when|while|if|because|that|what|how|why|who|which|where|before|after|until|since|though|although|so|once|whether|[;:(—–])$/;
const ADVERB = /^(?:\p{L}+ly|never|always|often|also|still|just|now|soon)$/u;

/** One sentence that speaks of {{user}}, told to the reader: "You arrive and knock", "Mara watches you". */
function addressed(sentence: string): string {
  let subject = true; // {{user}} here would be the subject
  let free = false; // the next verb belongs to {{user}}
  let mine = false; // and so does one joined to it with "and"
  let others = false; // someone else has done something in this sentence
  return sentence.replace(/\{\{\s*user\s*\}\}(['’]s\b)?|[\p{L}'’]+|[,;:(—–]/giu, (word, own: string | undefined, at: number) => {
    const low = word.toLowerCase().replace('’', "'");
    if (low.startsWith('{{')) {
      const you = startsSentence(sentence.slice(0, at)) ? 'You' : 'you';
      free = subject && !own;
      mine = free && !others;
      subject = false;
      return own ? `${you}r` : you;
    }
    if (JOINS.test(low)) { subject = true; free = mine; return word; }
    if (CLAUSE.test(low)) { subject = true; free = mine = false; return word; }
    if (ADVERB.test(low)) return word;
    const verb = VERBS.get(low);
    const out = verb && free ? verb.replace("'", word.includes('’') ? '’' : "'") : word;
    if (verb && !free) { others = true; mine = false; }
    subject = free = false;
    return out;
  });
}

/** Fills in {{user}} and {{char}}. Pure: the same text and names always give the same words. */
export function expandMacros(text: string, { user, char, thirdPerson }: MacroNames): string {
  if (!text.includes('{{')) return text;
  const named = char ? text.replace(CHAR, () => char) : text;
  if (user) return named.replace(USER, (_m, own?: string) => user + (own ?? ''));
  return named.replace(/[^.!?…\n]+/g, (sentence) => {
    if (sentence.search(USER) < 0) return sentence;
    if (!thirdPerson) return addressed(sentence);
    return sentence.replace(USER, (_m, own: string | undefined, at: number) =>
      `${startsSentence(sentence.slice(0, at)) ? 'The' : 'the'} protagonist${own ?? ''}`);
  });
}

/** The names a story gives its placeholders. {{char}} is only clear when a single character is not the protagonist. */
export function namesIn(story: Pick<Story, 'cast' | 'play'>): MacroNames {
  const hero = story.cast.find((c) => c.isPlayer)?.name.trim();
  const others = story.cast.filter((c) => !c.isPlayer);
  return {
    user: hero && hero.toLowerCase() !== 'you' ? hero : undefined,
    char: others.length === 1 ? others[0]!.name.trim() : undefined,
    thirdPerson: story.play?.perspective === 'third',
  };
}

/** The cast with its names filled in: {{char}} in a profile is that character. The same array when no profile has placeholders. */
export function namedCast(story: Pick<Story, 'cast' | 'play'>): Character[] {
  const names = namesIn(story);
  let changed = false;
  const cast = story.cast.map((c) => {
    const { context } = c;
    const texts = [c.role, c.appearance, c.personality, c.notes, context?.summary ?? '', ...(context?.fields ?? []).map((f) => f.text)];
    if (!texts.some((t) => t.includes('{{'))) return c;
    changed = true;
    const put = (text: string) => expandMacros(text, { ...names, char: c.isPlayer ? undefined : c.name.trim() });
    return {
      ...c, role: put(c.role), appearance: put(c.appearance), personality: put(c.personality), notes: put(c.notes),
      ...(context ? { context: {
        ...context,
        ...(context.summary ? { summary: put(context.summary) } : {}),
        ...(context.fields ? { fields: context.fields.map((f) => ({ ...f, text: put(f.text) })) } : {}),
      } } : {}),
    };
  });
  return changed ? cast : story.cast;
}

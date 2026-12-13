/**
 * Which picture a sampled instrument's window shows, by the words of its title and name: a flute
 * its flute, a tuba its tuba, a saron its gamelan. Where nothing in its words names one, the window
 * shows its family's (instrument-renders.tsx). The first rule that fits wins, so an organ's "Trumpet"
 * stop stays an organ and a bass clarinet a clarinet.
 */

export type PictureKey =
  | 'organ'
  | 'drum-machine'
  | 'pipes'
  | 'harmonium'
  | 'accordion'
  | 'electric-grand'
  | 'upright-piano'
  | 'double-bass'
  | 'violin'
  | 'cello'
  | 'harp'
  | 'erhu'
  | 'koto'
  | 'electric-guitar'
  | 'flute'
  | 'clarinet'
  | 'oboe'
  | 'bassoon'
  | 'ocarina'
  | 'sax'
  | 'trumpet'
  | 'french-horn'
  | 'trombone'
  | 'tuba'
  | 'marimba'
  | 'vibraphone'
  | 'glockenspiel'
  | 'timpani'
  | 'bass-drum'
  | 'snare-drum'
  | 'congas'
  | 'tabla'
  | 'steel-pan'
  | 'singing-bowl'
  | 'angklung'
  | 'khaen'
  | 'bonang'
  | 'gamelan'
  | 'gong'
  | 'hand-percussion';

const RULES: readonly (readonly [RegExp, PictureKey])[] = [
  // (an organ's stops are named for what they imitate: it's an organ all the same)
  [/\borgan\b/, 'organ'],
  [/\b(loops?|blips|glitch(es)?|impacts?|vinyl|textures?|bass hits)\b/, 'drum-machine'],
  [/\bwhistles?\b/, 'pipes'],
  [/\bharmonium\b/, 'harmonium'],
  [/\baccordions?\b/, 'accordion'],
  // (an electric grand's strings in a short grand's case, on legs: its own, also where it's layered with
  // an upright)
  [/\b(cp ?[78]0|electric grands?)\b/, 'electric-grand'],
  [/\b(upright piano|honky.?tonk)\b/, 'upright-piano'],
  [/\b(double bass(es)?|contrabass(es)?|upright bass|basses)\b/, 'double-bass'],
  [/\b(violins?|violas?|fiddles?)\b/, 'violin'],
  [/\b(cellos?|violoncellos?)\b/, 'cello'],
  [/\bharps?\b/, 'harp'],
  [/\berhu\b/, 'erhu'],
  [/\b(dan tranh|koto|guzheng|zither)\b/, 'koto'],
  [/\b(electric guitars?|distorted|zinc|blackheart|ironface)\b/, 'electric-guitar'],
  [/\b(flutes?|piccolos?)\b/, 'flute'],
  [/\bclarinets?\b/, 'clarinet'],
  [/\b(oboes?|cor anglais|english horn)\b/, 'oboe'],
  [/\bbassoons?\b/, 'bassoon'],
  [/\bocarinas?\b/, 'ocarina'],
  [/\b(saxophones?|sax)\b/, 'sax'],
  [/\b(trumpets?|cornets?|flugelhorns?)\b/, 'trumpet'],
  [/\b(french horns?|horns?)\b/, 'french-horn'],
  [/\btrombones?\b/, 'trombone'],
  [/\b(tubas?|euphoniums?|sousaphones?)\b/, 'tuba'],
  [/\b(marimbas?|xylophones?)\b/, 'marimba'],
  [/\b(vibraphones?|vibes)\b/, 'vibraphone'],
  [/\b(glockenspiel|crotales|celesta)\b/, 'glockenspiel'],
  [/\b(timpani|kettle ?drums?)\b/, 'timpani'],
  [/\bbass drums?\b/, 'bass-drum'],
  [/\bsnares?\b/, 'snare-drum'],
  [/\b(congas?|bongos?|tumba|kendhang|djembe|turtle drum|hand drums?)\b/, 'congas'],
  [/\btablas?\b/, 'tabla'],
  [/\b(steel ?pans?|steel drums?)\b/, 'steel-pan'],
  [/\b(singing bowls?|bowls|hand bells)\b/, 'singing-bowl'],
  [/\bangklung\b/, 'angklung'],
  [/\b(khaen|khene)\b/, 'khaen'],
  [/\b(bonang|reyong|kenong|kethuk|kempyang|trompong)\b/, 'bonang'],
  [/\b(saron|demung|peking|slenthem|gend[eè]r|gangsa|calung|jegogan|kantilan|pemade|gambang|gamelan)\b/, 'gamelan'],
  [/\b(gongs?|tam.?tams?|kempul|kempur|kemong|kempli)\b/, 'gong'],
  [
    /\b(tambourines?|triangles?|shakers?|cabasa|claves|wood ?blocks?|temple blocks?|sleigh bells|wind chimes|chimes|cymbals?|hi.?hats?|slit drums?|bell tree|hand percussion|guiro|maracas|cowbells?|castanets)\b/,
    'hand-percussion',
  ],
];

/** The picture an instrument's words name (its title, its name), or null for its family's. */
export function pictureFor(...words: (string | undefined)[]): PictureKey | null {
  const text = words.filter(Boolean).join(' ').toLowerCase().replace(/[-_]+/g, ' ');
  for (const [rule, key] of RULES) if (rule.test(text)) return key;
  return null;
}

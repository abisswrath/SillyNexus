import { fold } from './lines.ts';
import { properKey, type MentionKey } from './lore.ts';

const words = (list: string): ReadonlySet<string> => new Set(fold(list).split(' '));

/** Articles, particles, titles and adjectives. Nobody is called just "The", "Captain" or "Old". */
const SKIPPED = words(`
  the a of in on at from with and our your
  el la los las un una unos unas del de y
  le les une du au aux der die das ein eine von vom zu zum zur
  il gli i uno della dello dei degli delle dal dalla o os as um uma uns umas dos das

  lord lady sir dame madam madame mr mrs ms mx miss mister master mistress dr doctor prof professor
  captain capt cpt commander cmdr lieutenant lt sergeant sgt corporal cpl private major colonel col general gen admiral
  officer detective inspector constable agent sheriff deputy marshal warden chief
  king queen prince princess duke duchess count countess baron baroness viscount viscountess marquess emperor empress chancellor
  saint st father mother brother sister uncle aunt auntie grandpa grandma grandfather grandmother granny
  reverend rev pastor priest priestess bishop archbishop pope cardinal abbot abbess deacon
  judge mayor governor president senator minister ambassador knight squire elder coach nurse chef

  señor señora señorita sr sra srta doctora dra profesor profesora capitán capitana comandante teniente sargento sargenta cabo
  coronel almirante agente inspectora comisario comisaria príncipe princesa duque duquesa conde condesa marqués marquesa barón
  baronesa emperador emperatriz san santo santa fray sor padre madre hermano hermana tío abuelo abuela maestro maestra
  juez jueza alcalde alcaldesa obispo caballero dama

  monsieur m mme mademoiselle mlle docteur professeur capitaine commandant sergent caporal général amiral inspecteur commissaire
  roi reine princesse duc duchesse comte comtesse marquis marquise baronne empereur impératrice sainte frère sœur soeur père mère
  oncle tante maître maîtresse juge maire évêque abbé chevalier seigneur

  herr frau fräulein doktor kapitän hauptmann leutnant feldwebel oberst kommissar kommissarin inspektor inspektorin
  könig königin prinz prinzessin herzog herzogin graf gräfin freiherr baronin kaiser kaiserin sankt vater mutter bruder schwester
  onkel opa oma meister meisterin richter richterin bürgermeister bürgermeisterin bischof abt ritter pater

  signor signore signora signorina sig dottor dottore dottoressa dott professore professoressa capitano tenente sergente caporale
  colonnello generale ammiraglio ispettore ispettrice commissario commissaria re principe principessa duca duchessa conte contessa
  marchese marchesa barone baronessa imperatore imperatrice frate fra suor fratello sorella zio nonno nonna giudice sindaco vescovo
  cavaliere messer ser

  senhor senhora senhorita dona doutor doutora capitão capitã inspetor inspetora rei rainha condessa marquês barão imperador
  imperatriz são frei irmão irmã pai mãe tio avô avó mestre mestra juiz juíza prefeito prefeita bispo cavaleiro

  old young little big great grand high small tall poor dear blind mad holy
  viejo vieja joven pequeño pequeña gran grande vieux vieille jeune petit petite gros grosse
  alter alte alten junger junge kleiner kleine großer große vecchio vecchia giovane piccolo piccola velho velha jovem pequeno pequena`);

/** Names that are ordinary words too. In running text only the capital letter tells them apart. */
const COMMON = words(`
  will may hope mark rose grace faith joy dawn sky rain bill guy hunter chase art june april august summer winter autumn
  amber ruby pearl jade ivy lily violet iris daisy olive heather holly robin jack frank grant pat sue rob drew dean earl don dom
  miles max nick pierce ray reed rich rusty sandy sterling victor wade ward woody angel candy carol charity cherry crystal destiny
  eve ginger harmony honey melody mercy misty penny star sunny trinity brook chance clay cliff dale dusty ember flint forest fox
  glen hawk hazel heath jewel lance raven river rock sage scout stone storm wolf shadow night moon ash colt cash ace bear cat crow
  red blue green black white grey gray silver gold golden scarlet
  man woman boy girl child kid stranger guard soldier merchant innkeeper bartender witch wizard mage thief ghost friend
  rosa luz sol paz cruz mar alma alba flor cielo estrella gloria esperanza soledad pilar ángel león blanca clara reina rey tía
  hombre mujer niño niña chico chica pierre claire aurore blanche fleur homme femme garçon fille ernst stern mann mädchen
  luce stella gioia bianca viola chiara regina donna zia uomo ragazzo ragazza branca estrela graça homem mulher menino menina
  al an da des di do lo mi my son su van`);

const ELIDED = /^(?:l|un|dell)['’]/i;
const plain = (word: string) => fold(word).replace(/\.+$/, '');

/**
 * What a passage calls someone besides their full name: the first word after any article or title ("Rourke" for Captain Rourke).
 * Unless it opens the name and is nothing but a name, it has to be written as one.
 */
export function shortName(name: string): { word: string; key: MentionKey } | undefined {
  const parts = name.split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}.]+$/gu, '')).filter(Boolean);
  const at = parts.findIndex((w) => !SKIPPED.has(plain(w)) && !ELIDED.test(w));
  const word = parts[at];
  if (!word || word.length < 2) return undefined;
  return { word, key: at > 0 || COMMON.has(plain(word)) ? properKey(word) : word };
}

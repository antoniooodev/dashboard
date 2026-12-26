/** Solids that a project, an article or a person can use. Each has one picture in `public/art/shapes`. */
const families = {
  Solidi: [
    ["portal", "Portale", "porta ingresso"],
    ["sphere", "Sfera", "palla"],
    ["quarter", "Quarto", "spicchio"],
    ["leaf", "Foglia", "petalo"],
    ["ring", "Anello", "cerchio"],
    ["stairs", "Scala", "gradini crescita"],
    ["cross", "Croce", "aiuto salute"],
    ["cone", "Cono", "punta"],
    ["cube", "Cubo", "dado blocco"],
    ["cylinder", "Cilindro", "colonna"],
    ["pyramid", "Piramide", "triangolo"],
    ["hexagon", "Esagono", "dado bullone"],
    ["arch", "Arco", "arcobaleno"],
    ["rings", "Anelli", "legame unione"],
    ["stack", "Pila", "strati"],
    ["puzzle", "Tassello", "puzzle parte"],
  ],
  Lavoro: [
    ["bulb", "Lampadina", "idea luce"],
    ["pencil", "Matita", "scrivere disegno"],
    ["megaphone", "Megafono", "campagna marketing"],
    ["target", "Bersaglio", "obiettivo"],
    ["gear", "Ingranaggio", "tecnica produzione"],
    ["key", "Chiave", "sicurezza accesso"],
    ["book", "Libro", "studio formazione"],
    ["flag", "Bandiera", "traguardo"],
    ["hourglass", "Clessidra", "tempo scadenza"],
    ["chart", "Grafico", "numeri dati"],
    ["rocket", "Razzo", "lancio partenza"],
    ["laptop", "Portatile", "computer sviluppo"],
    ["envelope", "Busta", "posta email"],
  ],
  Luoghi: [
    ["house", "Casa", "immobiliare abitazione"],
    ["building", "Palazzo", "azienda ufficio"],
    ["shop", "Negozio", "vendita bottega"],
    ["lighthouse", "Faro", "guida mare"],
    ["mountain", "Montagna", "neve cima"],
    ["tent", "Tenda", "campeggio evento"],
    ["factory", "Fabbrica", "industria produzione"],
    ["globe", "Mappamondo", "mondo viaggi"],
  ],
  Natura: [
    ["tree", "Albero", "ambiente verde"],
    ["fir", "Abete", "bosco natale"],
    ["flower", "Fiore", "primavera"],
    ["cloud", "Nuvola", "cloud cielo"],
    ["sun", "Sole", "estate giorno"],
    ["moon", "Luna", "notte"],
    ["drop", "Goccia", "acqua"],
    ["flame", "Fiamma", "fuoco"],
    ["cactus", "Cactus", "deserto"],
    ["mushroom", "Fungo", "bosco"],
    ["planet", "Pianeta", "spazio"],
    ["plant", "Pianta", "vaso ufficio"],
  ],
  Cose: [
    ["cup", "Tazza", "caffè pausa"],
    ["diamond", "Diamante", "valore qualità"],
    ["heart", "Cuore", "salute persone"],
    ["star", "Stella", "preferito"],
    ["bolt", "Fulmine", "energia"],
    ["crown", "Corona", "marca"],
    ["gift", "Regalo", "festa"],
    ["balloon", "Palloncino", "festa evento"],
    ["car", "Auto", "viaggi mobilità"],
    ["boat", "Barca", "mare"],
    ["trophy", "Trofeo", "premio"],
    ["headphones", "Cuffie", "musica audio"],
    ["icecream", "Gelato", "cibo estate"],
    ["die", "Dado", "gioco"],
    ["umbrella", "Ombrello", "pioggia"],
    ["duck", "Paperella", "gioco"],
    ["cat", "Gatto", "animali"],
  ],
  Magazzino: [
    ["box", "Scatola", "pacco spedizione"],
    ["shelf", "Scaffale", "magazzino"],
    ["pallet", "Bancale", "merce"],
    ["trolley", "Carrello", "trasporto"],
    ["truck", "Camion", "consegne logistica"],
    ["label", "Etichetta", "prezzo"],
    ["roll", "Rotolo", "nastro"],
    ["jar", "Barattolo", "conserva"],
    ["bottle", "Bottiglia", "acqua"],
    ["sack", "Sacco", "farina"],
    ["scale", "Bilancia", "peso"],
    ["monitor", "Monitor", "schermo"],
    ["camera", "Fotocamera", "foto riprese"],
    ["phone", "Telefono", "cellulare"],
    ["lamp", "Lampada", "luce"],
    ["chair", "Sedia", "arredo"],
    ["shirt", "Maglietta", "vestiti moda"],
    ["hat", "Cappello", "vestiti"],
    ["backpack", "Zaino", "borsa scuola"],
    ["hammer", "Martello", "attrezzi lavori"],
    ["screw", "Vite", "ferramenta"],
    ["brush", "Pennello", "pittura"],
  ],
} as const;

export type Family = keyof typeof families;
export type Shape = (typeof families)[Family][number][0];
export const familyNames = Object.keys(families) as Family[];
export const shapes: {
  id: Shape;
  label: string;
  words: string;
  family: Family;
}[] = familyNames.flatMap((family) =>
  families[family].map(([id, label, words]) => ({ id, label, words, family })),
);
const known = new Map(shapes.map((shape) => [shape.id as string, shape]));
export const isShape = (value: unknown): value is Shape =>
  typeof value === "string" && known.has(value);
export const shapeLabel = (id: Shape) => known.get(id)!.label;

/** Colors a project can take. Yellow is missing on purpose: it marks a decision. */
export const projectColors = {
  blue: "Blu",
  violet: "Viola",
  teal: "Verde",
  amber: "Arancione",
  rose: "Rosa",
  sky: "Cielo",
  green: "Prato",
  earth: "Terra",
} as const;
export type ProjectColor = keyof typeof projectColors;
export const isProjectColor = (value: unknown): value is ProjectColor =>
  typeof value === "string" && Object.hasOwn(projectColors, value);

const defaults: Record<ProjectColor, Shape> = {
  blue: "portal",
  violet: "sphere",
  teal: "quarter",
  amber: "leaf",
  rose: "ring",
  sky: "stairs",
  green: "cross",
  earth: "cone",
};
/** Projects without a chosen shape take the one that goes with their color. */
export const projectShape = (project: {
  color: string;
  shape?: string | null;
}) =>
  isShape(project.shape)
    ? project.shape
    : isProjectColor(project.color)
      ? defaults[project.color]
      : "cube";

const plain = (text: string) =>
  text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
/** Finds shapes by name or by the idea they stand for. */
export function findShapes(query: string, family?: Family) {
  const wanted = plain(query.trim());
  return shapes.filter(
    (shape) =>
      (!family || shape.family === family) &&
      (!wanted ||
        plain(shape.label + " " + shape.words)
          .split(" ")
          .some((word) => word.startsWith(wanted))),
  );
}

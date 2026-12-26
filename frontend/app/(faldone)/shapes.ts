import { type Message, msg, t } from "../text";

/** Solids that a project, an article or a person can use. Each has one picture in `public/art/shapes`. */
const families = {
  solids: [
    ["portal", msg("Portal::shape"), msg("door entrance::search")],
    ["sphere", msg("Sphere::shape"), msg("ball::search")],
    ["quarter", msg("Quarter::shape"), msg("slice wedge::search")],
    ["leaf", msg("Leaf::shape"), msg("petal::search")],
    ["ring", msg("Ring::shape"), msg("circle::search")],
    ["stairs", msg("Stairs::shape"), msg("steps growth::search")],
    ["cross", msg("Cross::shape"), msg("help health::search")],
    ["cone", msg("Cone::shape"), msg("tip::search")],
    ["cube", msg("Cube::shape"), msg("block dice::search")],
    ["cylinder", msg("Cylinder::shape"), msg("column::search")],
    ["pyramid", msg("Pyramid::shape"), msg("triangle::search")],
    ["hexagon", msg("Hexagon::shape"), msg("nut bolt::search")],
    ["arch", msg("Arch::shape"), msg("rainbow::search")],
    ["rings", msg("Rings::shape"), msg("bond union::search")],
    ["stack", msg("Stack::shape"), msg("layers::search")],
    ["puzzle", msg("Puzzle piece::shape"), msg("part jigsaw::search")],
  ],
  work: [
    ["bulb", msg("Light bulb::shape"), msg("idea light::search")],
    ["pencil", msg("Pencil::shape"), msg("write draw::search")],
    ["megaphone", msg("Megaphone::shape"), msg("campaign marketing::search")],
    ["target", msg("Target::shape"), msg("goal::search")],
    ["gear", msg("Gear::shape"), msg("engineering production::search")],
    ["key", msg("Key::shape"), msg("security access::search")],
    ["book", msg("Book::shape"), msg("study training::search")],
    ["flag", msg("Flag::shape"), msg("milestone::search")],
    ["hourglass", msg("Hourglass::shape"), msg("time deadline::search")],
    ["chart", msg("Chart::shape"), msg("numbers data::search")],
    ["rocket", msg("Rocket::shape"), msg("launch start::search")],
    ["laptop", msg("Laptop::shape"), msg("computer development::search")],
    ["envelope", msg("Envelope::shape"), msg("mail email::search")],
  ],
  places: [
    ["house", msg("House::shape"), msg("home property::search")],
    ["building", msg("Building::shape"), msg("company office::search")],
    ["shop", msg("Shop::shape"), msg("sale store::search")],
    ["lighthouse", msg("Lighthouse::shape"), msg("guide sea::search")],
    ["mountain", msg("Mountain::shape"), msg("snow peak::search")],
    ["tent", msg("Tent::shape"), msg("camping event::search")],
    ["factory", msg("Factory::shape"), msg("industry production::search")],
    ["globe", msg("Globe::shape"), msg("world travel::search")],
  ],
  nature: [
    ["tree", msg("Tree::shape"), msg("environment green::search")],
    ["fir", msg("Fir tree::shape"), msg("forest christmas::search")],
    ["flower", msg("Flower::shape"), msg("spring::search")],
    ["cloud", msg("Cloud::shape"), msg("sky::search")],
    ["sun", msg("Sun::shape"), msg("summer day::search")],
    ["moon", msg("Moon::shape"), msg("night::search")],
    ["drop", msg("Drop::shape"), msg("water::search")],
    ["flame", msg("Flame::shape"), msg("fire::search")],
    ["cactus", msg("Cactus::shape"), msg("desert::search")],
    ["mushroom", msg("Mushroom::shape"), msg("forest::search")],
    ["planet", msg("Planet::shape"), msg("space::search")],
    ["plant", msg("Plant::shape"), msg("pot office::search")],
  ],
  things: [
    ["cup", msg("Cup::shape"), msg("coffee break::search")],
    ["diamond", msg("Diamond::shape"), msg("value quality::search")],
    ["heart", msg("Heart::shape"), msg("health people::search")],
    ["star", msg("Star::shape"), msg("favorite::search")],
    ["bolt", msg("Lightning::shape"), msg("energy bolt::search")],
    ["crown", msg("Crown::shape"), msg("brand::search")],
    ["gift", msg("Gift::shape"), msg("party::search")],
    ["balloon", msg("Balloon::shape"), msg("party event::search")],
    ["car", msg("Car::shape"), msg("travel mobility::search")],
    ["boat", msg("Boat::shape"), msg("sea::search")],
    ["trophy", msg("Trophy::shape"), msg("prize award::search")],
    ["headphones", msg("Headphones::shape"), msg("music audio::search")],
    ["icecream", msg("Ice cream::shape"), msg("food summer::search")],
    ["die", msg("Die::shape"), msg("game dice::search")],
    ["umbrella", msg("Umbrella::shape"), msg("rain::search")],
    ["duck", msg("Rubber duck::shape"), msg("game::search")],
    ["cat", msg("Cat::shape"), msg("animals::search")],
  ],
  warehouse: [
    ["box", msg("Box::shape"), msg("parcel shipping::search")],
    ["shelf", msg("Shelf::shape"), msg("warehouse::search")],
    ["pallet", msg("Pallet::shape"), msg("goods::search")],
    ["trolley", msg("Trolley::shape"), msg("transport cart::search")],
    ["truck", msg("Truck::shape"), msg("deliveries logistics::search")],
    ["label", msg("Tag::shape"), msg("price label::search")],
    ["roll", msg("Roll::shape"), msg("tape::search")],
    ["jar", msg("Jar::shape"), msg("preserve::search")],
    ["bottle", msg("Bottle::shape"), msg("water::search")],
    ["sack", msg("Sack::shape"), msg("flour::search")],
    ["scale", msg("Scales::shape"), msg("weight::search")],
    ["monitor", msg("Monitor::shape"), msg("screen::search")],
    ["camera", msg("Camera::shape"), msg("photo footage::search")],
    ["phone", msg("Phone::shape"), msg("mobile::search")],
    ["lamp", msg("Lamp::shape"), msg("light::search")],
    ["chair", msg("Chair::shape"), msg("furniture::search")],
    ["shirt", msg("T-shirt::shape"), msg("clothes fashion::search")],
    ["hat", msg("Hat::shape"), msg("clothes::search")],
    ["backpack", msg("Backpack::shape"), msg("bag school::search")],
    ["hammer", msg("Hammer::shape"), msg("tools works::search")],
    ["screw", msg("Screw::shape"), msg("hardware::search")],
    ["brush", msg("Brush::shape"), msg("painting::search")],
  ],
} as const;

export type Family = keyof typeof families;
export type Shape = (typeof families)[Family][number][0];
const familyNames = Object.keys(families) as Family[];
export const familyLabels: Record<Family, Message> = {
  solids: msg("Solids"),
  work: msg("Work::shapes"),
  places: msg("Places::shapes"),
  nature: msg("Nature"),
  things: msg("Things"),
  warehouse: msg("Warehouse"),
};
export const shapes: {
  id: Shape;
  label: Message;
  words: Message;
  family: Family;
}[] = familyNames.flatMap((family) =>
  families[family].map(([id, label, words]) => ({ id, label, words, family })),
);
const known = new Map(shapes.map((shape) => [shape.id as string, shape]));
export const isShape = (value: unknown): value is Shape =>
  typeof value === "string" && known.has(value);
export const shapeLabel = (id: Shape) => t(known.get(id)!.label);

/** Colors a project can take. Yellow is missing on purpose: it marks a decision. */
export const projectColors = {
  blue: msg("Blue::color"),
  violet: msg("Violet::color"),
  teal: msg("Teal::color"),
  amber: msg("Orange::color"),
  rose: msg("Pink::color"),
  sky: msg("Sky blue::color"),
  green: msg("Green::color"),
  earth: msg("Earth::color"),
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
        plain(t(shape.label) + " " + t(shape.words))
          .split(" ")
          .some((word) => word.startsWith(wanted))),
  );
}

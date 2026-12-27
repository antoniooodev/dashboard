import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

/** Finds a path of the front end, which runs from its folder or from above. */
export function frontendPath(...parts: string[]) {
  for (let dir = process.cwd(), i = 0; i < 4; i += 1, dir = dirname(dir))
    for (const base of [dir, join(dir, "frontend")]) {
      const path = join(base, ...parts);
      if (existsSync(path)) return realpathSync(path);
    }
  throw new Error(`${join(...parts)} is missing`);
}

/** Resolved by hand, so that the bundler leaves the packages alone. */
export const packagePath = (name: string) => frontendPath("node_modules", name);

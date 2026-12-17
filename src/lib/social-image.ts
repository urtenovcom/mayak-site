import { readFile } from "node:fs/promises";
import type { Metadata } from "next";

export async function withSocialImage(path: string, metadata: Metadata): Promise<Metadata> {
  const name = path === "/" ? "home" : path.slice(1);
  try {
    const image = (await readFile("/var/lib/mayak/studio-seo/" + name, "utf8")).trim();
    if (image.startsWith("/") && !image.startsWith("//")) {
      return { ...metadata, openGraph: { ...metadata.openGraph, images: [image] } };
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return metadata;
}

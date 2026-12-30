"use client";

import { t } from "../text";
import { Door, MarkScene } from "./door";

export default function NotFound() {
  return (
    <Door scene={<MarkScene />}>
      <h1>{t("This page doesn’t exist")}</h1>
      <p>{t("The address may be old or incomplete.")}</p>
      <a className="button primary large" href="/">
        {t("Open Forma")}
      </a>
    </Door>
  );
}

"use client";

import { EditArticleSheet, NewArticleSheet, RuleSheet } from "./article-form";
import { ArticleSheet } from "./article-sheet";
import { CountSheet } from "./count-sheet";
import { ImportSheet } from "./import-sheet";
import { LabelsSheet } from "./labels-sheet";
import { NewOrderSheet, OrderSheet } from "./order-sheet";
import { NewPlacesSheet, PlaceSheet } from "./place-sheet";
import { ReserveSheet } from "./reserve-sheet";
import { RolesSheet } from "./roles-sheet";
import { ScanSheet } from "./scan-sheet";
import { StockSheet } from "./stock-sheet";

/** Sheets of the warehouse, which every screen can open. */
export default function WarehouseSheet({
  kind,
  id,
  created,
}: {
  kind: string;
  id: string;
  /** Replaces a finished form with what it made. */
  created: (sheet: string) => void;
}) {
  if (kind === "article") {
    const [article, tab] = id.split("/");
    return <ArticleSheet key={article} id={article} tab={tab} />;
  }
  if (kind === "article-new")
    return <NewArticleSheet name={id} created={created} />;
  if (kind === "article-edit") return <EditArticleSheet id={id} />;
  if (kind === "article-rule") return <RuleSheet id={id} />;
  if (kind === "stock") return <StockSheet id={id} />;
  if (kind === "stock-reserve") return <ReserveSheet id={id} />;
  if (kind === "stock-place") return <PlaceSheet id={id} />;
  if (kind === "stock-place-new") return <NewPlacesSheet />;
  if (kind === "stock-order") return <OrderSheet id={id} />;
  if (kind === "stock-order-new") return <NewOrderSheet created={created} />;
  if (kind === "stock-count") return <CountSheet id={id} />;
  if (kind === "stock-labels") return <LabelsSheet id={id} />;
  if (kind === "stock-import") return <ImportSheet />;
  if (kind === "stock-roles") return <RolesSheet />;
  if (kind === "stock-scan") return <ScanSheet />;
  return null;
}

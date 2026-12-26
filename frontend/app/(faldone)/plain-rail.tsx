import { AreaObject, type Area } from "./art";
import { SignOut } from "./sign-out";

/** The bar of a page that belongs to no workspace, so it has no menu. */
export const PlainRail = ({
  title,
  object,
  children,
}: {
  title: string;
  object: Area;
  children?: React.ReactNode;
}) => (
  <header className="plain-rail">
    <AreaObject name={object} />
    <span>{title}</span>
    <nav aria-label="Dove andare">
      {children}
      <SignOut className="button" />
    </nav>
  </header>
);

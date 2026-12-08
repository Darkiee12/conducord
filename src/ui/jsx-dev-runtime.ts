import { Fragment, jsx, type JSX, type UiComponent } from "./jsx-runtime";
import type { UiNode } from "./nodes";

export const jsxDEV = <Props>(component: UiComponent<Props>, props: Props): UiNode =>
  jsx(component, props);

export { Fragment, jsx };

export type { JSX };

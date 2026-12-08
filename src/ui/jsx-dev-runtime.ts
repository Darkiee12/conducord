import { Fragment, jsx, type JSX, type UiComponent } from "#ui/jsx-runtime";
import type { UiNode } from "#ui/nodes";

export const jsxDEV = <Props>(component: UiComponent<Props>, props: Props): UiNode =>
  jsx(component, props);

export { Fragment, jsx };

export type { JSX };

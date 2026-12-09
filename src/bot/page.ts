import { Schema } from "effect";
import type { RenderableMessagePayload } from "#bot/responders";

export const PageDelivery = Schema.Literals(["reply", "update", "followup"]);

export type PageDelivery = typeof PageDelivery.Type;

export interface PageMakeOptions<Props> {
  readonly delivery: PageDelivery;
  readonly render: (props: Props) => RenderableMessagePayload;
}

export interface PageDefinition<Props> {
  readonly kind: "Page";
  readonly delivery: PageDelivery;
  readonly render: (props: Props) => RenderableMessagePayload;
}

export const Page = {
  make: <Props>(config: PageMakeOptions<Props>): PageDefinition<Props> => ({
    kind: "Page",
    delivery: config.delivery,
    render: config.render,
  }),
} as const;

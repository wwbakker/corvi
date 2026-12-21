/**
 * An operation's parameters as data: read once from its schema's JSON Schema, so the CLI can
 * coerce argv and print usage, and the MCP server can describe a tool, without either re-reading
 * the schema itself.
 */
import { Schema } from "effect";

import type { AnyOperation } from "./types.ts";

export type ParameterType = "string" | "integer" | "number" | "boolean" | "array";

export type ParameterSpec = {
  readonly key: string;
  readonly type: ParameterType;
  readonly required: boolean;
  /** What the parameter is, as a noun phrase: "the message number of the turn to await". */
  readonly description: string;
  /** The values a closed parameter takes. */
  readonly values?: readonly string[];
  /** The JSON Schema of the parameter itself, as a tool's input schema carries it. */
  readonly jsonSchema: Readonly<Record<string, unknown>>;
};

type JsonProperty = {
  readonly type?: string;
  readonly enum?: readonly unknown[];
  readonly description?: string;
};

const typeOf = (property: JsonProperty): ParameterType => {
  switch (property.type) {
    case "integer":
    case "number":
    case "boolean":
    case "array":
      return property.type;
    default:
      return "string";
  }
};

const SPECS = new WeakMap<AnyOperation, readonly ParameterSpec[]>();

/** The operation's parameters, in schema order. */
export const parameterSpecs = (op: AnyOperation): readonly ParameterSpec[] => {
  const cached = SPECS.get(op);
  if (cached !== undefined) return cached;
  const document = Schema.toJsonSchemaDocument(op.parameters);
  const schema = document.schema as {
    readonly properties?: Readonly<Record<string, JsonProperty>>;
    readonly required?: readonly string[];
  };
  const required = new Set(schema.required ?? []);
  const specs = Object.entries(schema.properties ?? {}).map(([key, property]): ParameterSpec => {
    if (property.description === undefined) {
      throw new Error(`${op.name}: parameter ${key} has no description`);
    }
    return {
      key,
      type: typeOf(property),
      required: required.has(key),
      description: property.description,
      ...(property.enum === undefined ? {} : { values: property.enum.map(String) }),
      jsonSchema: property as Record<string, unknown>,
    };
  });
  SPECS.set(op, specs);
  return specs;
};

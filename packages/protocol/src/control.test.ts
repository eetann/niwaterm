import { describe, expect, test } from "bun:test";
import {
  type ControlMessage,
  decodeControlMessage,
  encodeControlMessage,
  parseControlMessage,
  PROTOCOL_VERSION,
} from "./control";

describe("parseControlMessage", () => {
  const messages: ControlMessage[] = [
    { type: "hello", protocol: PROTOCOL_VERSION, vt: "1.3.0", client: "gui" },
    { type: "hello", protocol: PROTOCOL_VERSION, vt: null, client: "niwa" },
    {
      type: "hello",
      protocol: PROTOCOL_VERSION,
      vt: null,
      client: "niwa",
      auth: { type: "token", token: "abc" },
    },
    { type: "welcome", protocol: PROTOCOL_VERSION, vt: "1.3.0", server: "0.0.1" },
    {
      type: "reject",
      reason: "vt",
      message: "mismatch",
      protocol: PROTOCOL_VERSION,
      vt: "1.3.0",
      server: "0.0.1",
    },
    {
      type: "reject",
      reason: "auth",
      message: "wrong token",
      protocol: PROTOCOL_VERSION,
      vt: "1.3.0",
      server: "0.0.1",
    },
    { type: "call", id: 1, method: "ping", params: { a: 1 } },
    { type: "result", id: 1, result: { pong: true } },
    { type: "error", id: 1, error: { message: "unknown method: x" } },
    { type: "notify", method: "model.changed", params: [1, 2] },
  ];
  for (const m of messages) {
    test(`${m.type}を往復できる`, () => {
      expect(decodeControlMessage(encodeControlMessage(m))).toEqual(m);
    });
  }

  test("JSONでない・形が合わないものはnull", () => {
    expect(parseControlMessage("{")).toBeNull();
    expect(parseControlMessage("[]")).toBeNull();
    expect(parseControlMessage(JSON.stringify({ type: "call", id: -1, method: "x" }))).toBeNull();
    expect(parseControlMessage(JSON.stringify({ type: "call", id: 1.5, method: "x" }))).toBeNull();
    expect(parseControlMessage(JSON.stringify({ type: "hello", protocol: 1 }))).toBeNull();
    expect(parseControlMessage(JSON.stringify({ type: "unknown" }))).toBeNull();
    const hello = { type: "hello", protocol: 1, vt: null, client: "niwa" };
    expect(parseControlMessage(JSON.stringify({ ...hello, auth: { type: "token" } }))).toBeNull();
    expect(parseControlMessage(JSON.stringify({ ...hello, auth: "abc" }))).toBeNull();
  });
});

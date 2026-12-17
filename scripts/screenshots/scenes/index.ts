import type { Scene } from "../shot";
import { browser } from "./browser";
import { cli } from "./cli";
import { extend } from "./extend";
import { hero } from "./hero";
import { main } from "./main";
import { template } from "./template";

/** 撮影するシーン。`bun scripts/screenshots/run.ts <名前の一部>`で絞れる */
export const scenes: Scene[] = [hero, main, cli, browser, template, extend];

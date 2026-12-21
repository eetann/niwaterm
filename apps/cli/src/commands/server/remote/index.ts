import { define } from "gunshi";
import closeCommand from "./close";
import openCommand from "./open";
import showCommand from "./show";

export default define({
  name: "remote",
  description: "別のPC・スマホからTailscale経由で繋げるよう、tailnetのアドレスで待ち受ける",
  subCommands: {
    open: openCommand,
    close: closeCommand,
    show: showCommand,
  },
  run: () => {
    console.log('Run "niwa server remote --help" for available subcommands.');
  },
});

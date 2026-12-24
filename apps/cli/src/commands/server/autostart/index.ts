import { define } from "gunshi";
import clearCommand from "./clear";
import setCommand from "./set";
import showCommand from "./show";

export default define({
  name: "autostart",
  description: "ログインしたときにサーバーを起動させる（このPCのOSに登録する）",
  subCommands: {
    set: setCommand,
    clear: clearCommand,
    show: showCommand,
  },
  run: () => {
    console.log('Run "niwa server autostart --help" for available subcommands.');
  },
});

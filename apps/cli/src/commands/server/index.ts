import { define } from "gunshi";
import killCommand from "./kill";
import statusCommand from "./status";
import stopCommand from "./stop";

export default define({
  name: "server",
  description: "タブのプロセスを持つサーバーの様子を見る・止める",
  subCommands: {
    status: statusCommand,
    stop: stopCommand,
    kill: killCommand,
  },
  run: () => {
    console.log('Run "niwa server --help" for available subcommands.');
  },
});

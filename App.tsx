import { mount } from "nsh";
import { Window } from "nsh/desktop";
import { App, stopAllProcessesGracefully } from "./src/state/AppShell";

mount(() => (
  <Window
    id="main"
    title="Pi Desktop"
    titleBar={{ style: "hidden", controls: "app", height: 40 }}
    defaultSize={{ width: 1080, height: 760 }}
    minSize={{ width: 720, height: 520 }}
    defaultPosition="center"
    onClosePress={() => {
      void stopAllProcessesGracefully();
    }}
    onOpenChange={(e) => {
      if (!e.open) {
        void stopAllProcessesGracefully();
      }
    }}
  >
    {() => <App />}
  </Window>
));

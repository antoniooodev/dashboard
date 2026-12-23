import { PlatformFrame } from "../../platform-frame";
import { PlatformLifecycleConsole } from "../../platform-lifecycle-console";

export default function WorkspacePage() {
  return (
    <PlatformFrame>
      <PlatformLifecycleConsole resource="workspace" />
    </PlatformFrame>
  );
}

import { PlatformFrame } from "../../platform-frame";
import { PlatformLifecycleConsole } from "../../platform-lifecycle-console";

export default function HoldingsPage() {
  return (
    <PlatformFrame>
      <PlatformLifecycleConsole resource="holding" />
    </PlatformFrame>
  );
}

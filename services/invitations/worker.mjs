import { deliverInvitationMail } from "../../scripts/invitation-mail.mjs";
import { runWorker } from "../worker-runtime.mjs";

await runWorker({
  name: "Invitation mail worker",
  port: Number(process.env.INVITATION_MAIL_HEALTH_PORT ?? 4323),
  async cycle() {
    const { sent, queued, failed } = await deliverInvitationMail();
    return sent + queued + failed === 10 ? 0 : 5_000;
  },
});

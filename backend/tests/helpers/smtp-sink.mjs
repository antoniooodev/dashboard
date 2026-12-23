import { createServer } from "node:net";
import { createInterface } from "node:readline";

export function smtpSink() {
  const messages = [];
  const recipients = [];
  const server = createServer((socket) => {
    const reply = (line) => socket.write(line + "\r\n");
    let data = null;
    let recipient;
    reply("220 localhost test sink");
    createInterface({ input: socket }).on("line", (line) => {
      if (data && line !== ".") {
        data.push(line);
      } else if (data) {
        messages.push({ recipient, data: data.join("\r\n") });
        data = null;
        reply("250 accepted");
      } else if (line.startsWith("RCPT TO:")) {
        recipient = line.slice("RCPT TO:<".length, -1);
        recipients.push(recipient);
        const priorAttempts = recipients.filter(
          (value) => value === recipient,
        ).length;
        if (recipient.startsWith("retry") && priorAttempts === 1)
          reply("451 try again");
        else if (recipient.startsWith("reject"))
          reply("550 recipient unavailable");
        else reply("250 ok");
      } else if (line === "DATA") {
        data = [];
        reply("354 enter mail");
      } else if (line === "QUIT") {
        socket.end("221 bye\r\n");
      } else {
        reply("250 ok");
      }
    });
  });
  return { server, messages, recipients };
}

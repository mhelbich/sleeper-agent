import { Client, GatewayIntentBits } from "discord.js";

export function createClient() {
  return new Client({
    intents: [
      // Guild/channel caches and slash commands.
      GatewayIntentBits.Guilds,
      // Not privileged: who's in which voice channel (presence rules), and
      // @discordjs/voice's connection handshake.
      GatewayIntentBits.GuildVoiceStates,
    ],
    // Nothing ever pings (S2): sound names are user text and end up in messages.
    // Applies to Components V2 text and interaction replies too.
    allowedMentions: { parse: [], repliedUser: false },
  });
}

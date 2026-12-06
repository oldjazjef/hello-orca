import { Module } from "@nestjs/common";
import { ChatService } from "./chat.service.js";
import { MentionsService } from "./mentions.service.js";

@Module({ providers: [ChatService, MentionsService], exports: [ChatService, MentionsService] })
export class ChatModule {}

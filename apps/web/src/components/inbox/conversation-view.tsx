"use client";

import React from "react";
import { useState, useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { strings } from "@/lib/strings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { MessageItem, ConversationItem, ContactContext, Automode } from "./three-column-inbox";

interface ConversationViewProps {
  conversation: ConversationItem;
  messages: MessageItem[];
  contact: ContactContext | null;
  onSendMessage: (text: string) => void;
  onToggleAutomode: (id: string, automode: Automode) => void;
  onAssign: (id: string) => void;
}

export function ConversationView({
  conversation,
  messages,
  contact,
  onSendMessage,
  onToggleAutomode,
  onAssign,
}: ConversationViewProps) {
  const [inputValue, setInputValue] = useState("");
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputValue.trim()) return;
    onSendMessage(inputValue);
    setInputValue("");
  };

  return (
    <div className="flex flex-col h-full bg-background">
      <div className="flex items-center justify-between border-b border-border bg-background p-4">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-full bg-secondary/50 flex items-center justify-center text-sm font-medium text-secondary-foreground">
            {contact?.name.charAt(0).toUpperCase() || "?"}
          </div>
          <div>
            <h3 className="text-sm font-semibold">{contact?.name || conversation.contactName}</h3>
            <p className="text-xs text-muted-foreground">
              {contact?.phone || ""} · {contact?.segment || ""}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Badge variant="outline" className="text-[10px] px-2">
            {conversation.windowStatus === "closed"
              ? strings.inbox.windowClosed
              : strings.inbox.windowOpen}
          </Badge>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => onToggleAutomode(conversation.id, conversation.automode === "AI_ON" ? "HUMAN" : "AI_ON")}
          >
            {conversation.automode === "AI_ON" ? "IA" : "H"}
          </Button>
          {contact && (
            <Button variant="outline" size="sm" onClick={() => onAssign(conversation.id)}>
              {strings.inbox.assign}
            </Button>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        <ScrollArea className="h-full">
          <div className="flex flex-col gap-4">
            {messages.map((msg) => (
              <MessageBubble
                key={msg.id}
                message={msg}
                isOwn={msg.author === "human" || msg.author === "ai"}
              />
            ))}
            <div ref={messagesEndRef} />
          </div>
        </ScrollArea>
      </div>

      {messages.some((m) => m.aiStep) && (
        <div className="border-t border-border bg-background p-3">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className="animate-pulse">●</span>
            {messages.find((m) => m.aiStep)?.aiStep === "context" && strings.ai.title}
            {messages.find((m) => m.aiStep)?.aiStep === "analyzer" && "Analizando mensaje…"}
            {messages.find((m) => m.aiStep)?.aiStep === "generator" && strings.conversation.aiWriting}
            {messages.find((m) => m.aiStep)?.aiStep === "validator" && strings.conversation.aiValidating}
          </div>
        </div>
      )}

      <form onSubmit={handleSend} className="border-t border-border bg-background p-3">
        <div className="relative">
          <Input
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            placeholder={strings.conversation.placeholder}
            disabled={conversation.windowStatus === "closed"}
            className="pl-10 pr-10"
          />
          <Button
            type="submit"
            variant="outline"
            size="sm"
            className="absolute right-2 top-1/2 -translate-y-1/2"
            disabled={!inputValue.trim() || conversation.windowStatus === "closed"}
          >
            {strings.conversation.send}
          </Button>
        </div>
      </form>
    </div>
  );
}

function MessageBubble({
  message,
  isOwn,
}: {
  message: MessageItem;
  isOwn: boolean;
}) {
  const statusColors: Record<string, string> = {
    queued: "text-muted-foreground",
    sending: "text-muted-foreground animate-pulse",
    sent: "text-muted-foreground",
    delivered: "text-muted-foreground",
    read: "text-primary",
    failed: "text-destructive",
    unknown: "text-amber-500",
  };

  return (
    <div className={cn("flex gap-3 max-w-[80%]", isOwn ? "flex-row-reverse" : "")}>
      {isOwn ? null : (
        <div className="h-8 w-8 rounded-full bg-secondary/50 flex items-center justify-center text-xs font-medium">
          {message.author === "contact" ? "C" : message.author === "ai" ? "IA" : "A"}
        </div>
      )}

      <div className={cn(
        "rounded-lg px-4 py-2 text-sm break-words shadow-sm",
        isOwn ? "bg-primary text-primary-foreground rounded-tr-none" : "bg-secondary text-secondary-foreground rounded-tl-none",
      )}>
        <p>{message.text}</p>
        {message.status && (
          <span className={cn("text-[10px] mt-1 block", statusColors[message.status] || "")}>
            {message.status}
          </span>
        )}
        <span className="text-[10px] text-muted-foreground block mt-0.5">{message.time}</span>
      </div>

      {!isOwn ? null : (
        <div className="h-8 w-8 rounded-full bg-secondary/50 flex items-center justify-center text-xs font-medium">
          {message.author === "ai" ? "IA" : "Tú"}
        </div>
      )}
    </div>
  );
}

"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { cn } from "@/lib/utils";
import { strings } from "@/lib/strings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import type { ConversationItem, MessageItem, Automode } from "./three-column-inbox";
import { MessageMedia } from "@/components/history/message-media";
import { useOlderHistory } from "@/lib/history/use-older-history";
import { DISPLAY_TIME_ZONE, dayHeading, timelineWithDaySeparators } from "@/lib/history/day-groups";

interface ConversationViewProps {
  conversation: ConversationItem;
  messages: MessageItem[];
  contactName: string;
  contactPhone: string | null;
  contactSegment: string;
  onSendMessage: (text: string) => void;
  onRetryMessage: (messageId: string) => void;
  onDraftDecision: (messageId: string, decision: "approve" | "reject") => void;
  onToggleAutomode: (id: string, automode: Automode) => void;
  onAssign: (id: string) => void;
  onDismissConflict: (id: string) => void;
  /**
   * Página anterior de mensajes por cursor. Devuelve `false` si ya no quedan. Sin este prop no hay
   * paginación (la conversación carga sus mensajes completos); ver lib/history/use-older-history.ts.
   */
  onLoadOlder?: () => Promise<boolean>;
}

export function ConversationView({
  conversation,
  messages,
  contactName,
  contactPhone,
  contactSegment,
  onSendMessage,
  onRetryMessage,
  onDraftDecision,
  onToggleAutomode,
  onAssign,
  onDismissConflict,
  onLoadOlder,
}: ConversationViewProps) {
  const [inputValue, setInputValue] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messageListRef = useRef<HTMLDivElement>(null);
  const windowClosed = conversation.windowStatus === "closed";
  const aiStepMessage = [...messages].reverse().find((m) => m.aiStep);
  const lastMessageId = messages.at(-1)?.id;
  const { loading: loadingOlder } = useOlderHistory({ containerRef: messageListRef, loadOlder: onLoadOlder });
  const now = new Date();
  const timeline = timelineWithDaySeparators(
    messages.filter((m) => !(m.aiStep && !m.text)),
    DISPLAY_TIME_ZONE,
  );

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView?.({ behavior: "smooth" });
  }, [lastMessageId]);

  const handleSend = (e: FormEvent) => {
    e.preventDefault();
    if (!inputValue.trim() || windowClosed) return;
    onSendMessage(inputValue.trim());
    setInputValue("");
  };

  const nextAutomode: Automode = conversation.automode === "AI_ON" ? "HUMAN" : "AI_ON";

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-background p-4">
        <div className="flex min-w-0 items-center gap-3">
          <div
            aria-hidden="true"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-secondary/50 text-sm font-medium text-secondary-foreground"
          >
            {contactName.charAt(0).toUpperCase()}
          </div>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold">{contactName}</h2>
            <p className="truncate text-xs text-muted-foreground">
              {[contactPhone, contactSegment].filter(Boolean).join(" · ")}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline" className="px-2 text-[10px]">
            {windowClosed ? strings.inbox.windowClosed : strings.inbox.windowOpen}
          </Badge>
          <Badge variant={conversation.automode === "AI_ON" ? "secondary" : "outline"} className="px-2 text-[10px]">
            {conversation.automode === "AI_ON" ? strings.inbox.aiOn : strings.inbox.human}
          </Badge>
          <Button variant="outline" size="sm" onClick={() => onToggleAutomode(conversation.id, nextAutomode)}>
            {conversation.automode === "AI_ON" ? strings.inbox.switchToHuman : strings.inbox.switchToAi}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => onAssign(conversation.id)}
          >
            {conversation.assignedToMe ? strings.inbox.unassign : strings.inbox.assign}
          </Button>
        </div>
      </div>

      {conversation.automodeConflict && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/30 px-4 py-3 text-sm text-destructive">
          <div>
            <p className="font-medium">{strings.conversation.automodeConflictTitle}</p>
            <p className="text-xs">{strings.conversation.automodeConflict}</p>
          </div>
          <Button variant="outline" size="sm" onClick={() => onDismissConflict(conversation.id)}>
            {strings.conversation.dismiss}
          </Button>
        </div>
      )}

      <div ref={messageListRef} className="min-h-0 flex-1 overflow-y-auto p-4" data-testid="message-list">
        <div className="flex flex-col gap-4">
          {loadingOlder && (
            <p role="status" className="text-center text-xs text-muted-foreground">
              {strings.conversation.loadingOlder}
            </p>
          )}
          {timeline.map((item) =>
            item.kind === "separator" ? (
              <div key={item.key} role="separator" aria-label={dayHeading(item.at, now, strings.conversation.dayLabel)} className="flex items-center gap-3 text-xs text-muted-foreground">
                <span aria-hidden="true" className="h-px flex-1 bg-border" />
                <span>{dayHeading(item.at, now, strings.conversation.dayLabel)}</span>
                <span aria-hidden="true" className="h-px flex-1 bg-border" />
              </div>
            ) : (
              <MessageBubble
                key={item.key}
                message={item.message}
                onRetry={() => onRetryMessage(item.message.id)}
                onDraftDecision={(decision) => onDraftDecision(item.message.id, decision)}
              />
            ),
          )}
          <div ref={messagesEndRef} />
        </div>
      </div>

      {aiStepMessage?.aiStep && (
        <div role="status" className="border-t border-border bg-background px-4 py-2">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span aria-hidden="true" className="animate-pulse">●</span>
            <span>{strings.conversation.aiTyping}</span>
            <span>· {strings.conversation.aiStep[aiStepMessage.aiStep]}</span>
          </div>
        </div>
      )}

      <form onSubmit={handleSend} className="border-t border-border bg-background p-3">
        {windowClosed && (
          <p className="mb-2 text-xs text-muted-foreground">{strings.inbox.windowClosedHint}</p>
        )}
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setNotice(strings.conversation.attachNotice)}
            aria-label={strings.conversation.attach}
            title={strings.conversation.attach}
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </Button>
          <Input
            aria-label={strings.conversation.placeholder}
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            placeholder={windowClosed ? strings.conversation.placeholderClosed : strings.conversation.placeholder}
            disabled={windowClosed}
            className="flex-1"
          />
          <Button type="submit" variant="outline" size="sm" disabled={!inputValue.trim() || windowClosed}>
            {strings.conversation.send}
          </Button>
        </div>
        {notice && (
          <p role="status" className="mt-2 text-xs text-muted-foreground">
            {notice}
          </p>
        )}
      </form>
    </div>
  );
}

function MessageBubble({
  message,
  onRetry,
  onDraftDecision,
}: {
  message: MessageItem;
  onRetry: () => void;
  onDraftDecision: (decision: "approve" | "reject") => void;
}) {
  const isOwn = message.author === "human" || message.author === "ai";
  const avatarLabel = isOwn
    ? message.author === "ai"
      ? strings.message.authorShort.ai
      : strings.message.authorShort.me
    : strings.message.authorShort[message.author];

  const statusColors: Record<string, string> = {
    queued: "text-muted-foreground",
    sending: "text-muted-foreground animate-pulse",
    sent: "text-muted-foreground",
    delivered: "text-muted-foreground",
    read: "text-primary",
    failed: "text-destructive",
    unknown: "text-muted-foreground",
  };

  return (
    <div
      data-testid="message"
      data-message-id={message.id}
      data-status={message.status ?? ""}
      className={cn("flex max-w-[80%] gap-3", isOwn ? "ml-auto flex-row-reverse" : "")}
    >
      <div
        aria-hidden="true"
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-secondary/50 text-xs font-medium"
      >
        {avatarLabel}
      </div>

      <div
        className={cn(
          "min-w-0 rounded-lg px-4 py-2 text-sm shadow-sm break-words",
          isOwn && message.draftStatus !== "pending"
            ? "rounded-tr-none bg-primary text-primary-foreground"
            : "rounded-tl-none bg-secondary text-secondary-foreground",
        )}
      >
        {message.quote && (
          <div className="mb-2 rounded-md border-l-2 border-current bg-background/20 px-2 py-1 text-xs">
            <span className="block font-medium">{strings.conversation.quoteOf}</span>
            <span className="block truncate">{message.quote.text ?? strings.conversation.quoteUnavailable}</span>
          </div>
        )}

        {message.media && <div className="mb-1"><MessageMedia media={message.media} /></div>}

        {message.text && <p>{message.text}</p>}

        {message.draftStatus === "pending" && (
          <div className="mt-2 space-y-2 rounded-md border border-muted bg-muted/30 p-2 text-destructive">
            <p className="text-xs font-medium">{strings.conversation.draftPending}</p>
            <p className="text-xs">{strings.conversation.draftPendingHint}</p>
            <div className="flex gap-2">
              <Button size="sm" variant="default" onClick={() => onDraftDecision("approve")}>
                {strings.conversation.draftApprove}
              </Button>
              <Button size="sm" variant="outline" onClick={() => onDraftDecision("reject")}>
                {strings.conversation.draftReject}
              </Button>
            </div>
          </div>
        )}
        {message.draftStatus === "approved" && (
          <p className="mt-1 text-xs">{strings.conversation.draftApproved}</p>
        )}
        {message.draftStatus === "rejected" && (
          <p className="mt-1 text-xs">{strings.conversation.draftRejected}</p>
        )}

        {message.status && (
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <span className={cn("text-[10px]", statusColors[message.status] ?? "")}>
              {strings.message.status[message.status]}
            </span>
            {message.status === "failed" && (
              <>
                <span className="text-[10px] text-destructive">{strings.conversation.sendFailedHint}</span>
                <Button size="sm" variant="outline" className="h-6 px-2 text-[10px]" onClick={onRetry}>
                  {strings.conversation.retry}
                </Button>
              </>
            )}
            {message.status === "unknown" && (
              <>
                <span className="text-[10px] text-muted-foreground">{strings.conversation.sendUnknownHint}</span>
                <Button size="sm" variant="outline" className="h-6 px-2 text-[10px]" onClick={onRetry}>
                  {strings.conversation.checkStatus}
                </Button>
              </>
            )}
          </div>
        )}
        <span className="mt-0.5 block text-[10px] text-muted-foreground">{message.time}</span>
      </div>
    </div>
  );
}

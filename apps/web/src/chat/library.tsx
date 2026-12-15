import { createLibrary, defineComponent, useTriggerAction } from "@openuidev/react-lang";
import { z } from "zod/v4";
import { Button } from "@/components/ui/button";

/**
 * The only components a chat reply may use, so a model (or an email's text it quotes) can lay
 * out a reply but never run code. Replies are OpenUI Lang programs over this list.
 */
const Text = defineComponent({
  name: "Text",
  description: "A paragraph of plain text.",
  props: z.object({ text: z.string() }),
  component: ({ props }) => (
    <p className="text-sm leading-relaxed whitespace-pre-wrap">{props.text}</p>
  ),
});

const Choice = defineComponent({
  name: "Choice",
  description:
    "A question with buttons. Clicking one sends that option back as the member's next message.",
  props: z.object({ question: z.string(), options: z.array(z.string()) }),
  component: ({ props }) => {
    const triggerAction = useTriggerAction();
    return (
      <div className="flex flex-col gap-2">
        <p className="text-sm font-medium">{props.question}</p>
        <div className="flex flex-wrap gap-2">
          {props.options.map((option) => (
            <Button key={option} variant="outline" size="sm" onClick={() => triggerAction(option)}>
              {option}
            </Button>
          ))}
        </div>
      </div>
    );
  },
});

const DraftReply = defineComponent({
  name: "DraftReply",
  description: "A draft email reply for the member to review. Nothing is sent.",
  props: z.object({ to: z.string(), subject: z.string(), body: z.string() }),
  component: ({ props }) => (
    <div className="flex flex-col gap-1 rounded-lg border bg-muted/40 p-3 text-sm">
      <p>
        <span className="text-muted-foreground">To </span>
        {props.to}
      </p>
      <p>
        <span className="text-muted-foreground">Subject </span>
        {props.subject}
      </p>
      <p className="mt-1 leading-relaxed whitespace-pre-wrap">{props.body}</p>
    </div>
  ),
});

const Stack = defineComponent({
  name: "Stack",
  description: "A vertical list of blocks. Always the root.",
  props: z.object({ blocks: z.array(z.union([Text.ref, Choice.ref, DraftReply.ref])) }),
  component: ({ props, renderNode }) => (
    <div className="flex flex-col gap-3">{renderNode(props.blocks)}</div>
  ),
});

export const chatLibrary = createLibrary({
  root: "Stack",
  components: [Stack, Text, Choice, DraftReply],
});

/** A reply is an OpenUI Lang program when it starts with its entry point; anything else is text. */
export const isOpenUi = (content: string): boolean => content.trimStart().startsWith("root =");

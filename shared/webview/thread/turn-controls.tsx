import type { SteeringMessage } from "./client";
import { Interaction, InteractionQuestion } from "./interaction";
import { SteeringControl } from "./steering-control";
import type { SteeringAction } from "./steering-control";
import type { ThreadInteraction, ThreadInteractionResponse } from "./types";

export type TurnAction =
  | SteeringAction
  | { type: "cancel" }
  | { type: "respond"; id: string; response: ThreadInteractionResponse };

export const ThreadTurnControls = ({
  children,
  blocked = false,
  composer,
  interaction,
  steering,
  onAction,
}: {
  children: React.ReactNode;
  blocked?: boolean;
  composer: React.ReactNode;
  interaction?: ThreadInteraction;
  steering?: SteeringMessage[];
  onAction: (action: TurnAction) => void;
}): React.JSX.Element => {
  const prompt = interaction && (
    <Interaction
      interaction={interaction}
      onCancel={() => {
        onAction({ type: "cancel" });
      }}
      onRespond={(id, response) => {
        onAction({ id, response, type: "respond" });
      }}
    />
  );
  return (
    <>
      <div
        id="thread-content"
        className={
          interaction?.kind === "elicitation" ? "answering" : undefined
        }
        inert={blocked || interaction?.kind === "permission"}
      >
        {children}
        <SteeringControl messages={steering ?? []} onAction={onAction} />
        {interaction?.kind === "elicitation" ? (
          <div className="thread-elicitation">
            <InteractionQuestion interaction={interaction} />
            {prompt}
          </div>
        ) : null}
        {composer}
      </div>
      {interaction?.kind === "permission" ? prompt : null}
    </>
  );
};

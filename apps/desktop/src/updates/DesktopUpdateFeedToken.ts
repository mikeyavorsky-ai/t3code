/**
 * DesktopUpdateFeedToken - a private GitHub update feed's token, read from the OS keychain instead
 * of GH_TOKEN, which every spawned agent would inherit in place of its own gh login. On macOS:
 *   security add-generic-password -U -s "T4 Code update feed" -a <owner>/<repo> -w
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const UPDATE_FEED_KEYCHAIN_SERVICE = "T4 Code update feed";

export interface UpdateFeedToken {
  /** The token stored for `owner/repo`; none when there is no entry or the keychain refuses. */
  readonly read: (repository: string) => Effect.Effect<Option.Option<string>>;
}

export class DesktopUpdateFeedToken extends Context.Service<
  DesktopUpdateFeedToken,
  UpdateFeedToken
>()("@t3tools/desktop/updates/DesktopUpdateFeedToken") {}

class UpdateFeedTokenReadError extends Schema.TaggedError<UpdateFeedTokenReadError>()(
  "UpdateFeedTokenReadError",
  { cause: Schema.optional(Schema.Defect()) },
) {}

const nonEmpty = (secret: string | null | undefined) =>
  Option.fromNullishOr(secret?.trim() || undefined);

export const layer = Layer.succeed(DesktopUpdateFeedToken, {
  read: Effect.fn("DesktopUpdateFeedToken.read")(function* (repository: string) {
    return yield* Effect.tryPromise({
      try: async () => {
        // Loading the native binding at startup can prevent other platforms from opening.
        const Keyring = await import("@napi-rs/keyring");
        return await new Keyring.AsyncEntry(UPDATE_FEED_KEYCHAIN_SERVICE, repository).getPassword();
      },
      catch: (cause) => new UpdateFeedTokenReadError({ cause }),
    }).pipe(
      Effect.map(nonEmpty),
      // A missing or refused entry leaves the feed as built: public, or failing visibly on check.
      Effect.orElseSucceed(() => Option.none<string>()),
    );
  }),
});

export const layerTest = (tokens: Readonly<Record<string, string>> = {}) =>
  Layer.succeed(DesktopUpdateFeedToken, {
    read: Effect.fn("DesktopUpdateFeedToken.readTest")(function* (repository: string) {
      return yield* Effect.succeed(nonEmpty(tokens[repository]));
    }),
  });

import { useQuery } from "@tanstack/react-query";
import { useRpc } from "@getpaseo/plugin/client";
import { signInRpc } from "../shared/sign-in";
import { signInKey } from "./keys";
import { useDeviceSetting } from "./settings-store";
import { isPutAway, withPutAway } from "./sign-in-away";
import { signInStep, type SignInStep } from "./sign-in-view";

/** How often the logins are looked at while the step stands open, so it goes soon after the user signed in. */
const OPEN_MS = 5_000;

/**
 * The step *Sign in* of the project `projectId` (B294), read only while its box is there (`there`), and what puts it
 * away on this device; `gateway` as `signInStep` takes it.
 */
export function useSignIn(
  hostId: string,
  projectId: string,
  { there, open, gateway }: { there: boolean; open: boolean; gateway: boolean | null },
): { step: SignInStep | null; putAway(home: string): void } {
  const getSignIn = useRpc(signInRpc);
  const away = useDeviceSetting("signInPutAway");
  const { data } = useQuery({
    queryKey: signInKey(projectId, there),
    queryFn: () => getSignIn({ projectId }),
    enabled: there,
    refetchInterval: open ? OPEN_MS : 60_000,
    // A box made after this one was deleted has another home: nothing of this one comes back with it.
    gcTime: 0,
  });
  return {
    step: there ? signInStep(data, gateway, (home) => isPutAway(away.value, hostId, home)) : null,
    putAway: (home) => away.change((list) => withPutAway(list, hostId, home)),
  };
}

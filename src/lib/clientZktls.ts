import { PrimusZKTLS } from "@primuslabs/zktls-js-sdk";

export interface QuorumClientConfig {
  appId: string;
  templateId: string;
  userAddress: string;
  signRequest?: (requestJson: string) => Promise<string>;
}

/**
 * Browser-side Primus zkTLS helper for Quorum using `@primuslabs/zktls-js-sdk`.
 * Enables voters to prove their GitHub identity directly from their browser session.
 */
export async function startGithubClientAttestation(config: QuorumClientConfig): Promise<unknown> {
  const primus = new PrimusZKTLS();
  await primus.init(config.appId);
  const request = primus.generateRequestParams(config.templateId, config.userAddress);
  if (typeof request.setAttMode === "function") {
    request.setAttMode({
      algorithmType: "mpctls",
      resultType: "plain",
    });
  }
  const requestJson = request.toJsonString();
  const signedRequest = config.signRequest ? await config.signRequest(requestJson) : requestJson;
  return primus.startAttestation(signedRequest);
}

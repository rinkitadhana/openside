import { isAxiosError } from "axios";

export const RECORDING_REQUESTS_API = "/recording-requests";
export const RECORDING_REQUESTS_QUERY = ["recording-requests"];

export function recordingRequestError(error: unknown, fallback: string) {
  if (isAxiosError<{ message?: string }>(error)) {
    return error.response?.data.message ?? fallback;
  }
  return error instanceof Error ? error.message : fallback;
}

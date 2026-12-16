import { getUserFriendlyErrorMessage } from "@workspace/api-client-react";
import { toast } from "@/hooks/use-toast";

export function toastRequestError(
  error: unknown,
  title: string,
  fallback?: string,
): void {
  toast({
    title,
    description: getUserFriendlyErrorMessage(error, fallback),
    variant: "destructive",
  });
}

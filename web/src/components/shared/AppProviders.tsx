import { ClerkProvider } from "@clerk/clerk-react";
import { ThemeProvider } from "@/components/shared/ThemeProvider";
import ClerkTokenSync from "@/components/shared/ClerkTokenSync";
import { QueryProvider } from "@/utils/QueryProvider";
import { ToastHost } from "@/lib/toast";
import { isMarketingPreview } from "@/lib/marketingPreview";

const clerkPublishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY;

export function AppProviders({ children }: { children: React.ReactNode }) {
  if (!isMarketingPreview && !clerkPublishableKey) {
    return (
      <div className="min-h-screen w-full bg-background text-foreground flex items-center justify-center p-6">
        <div className="max-w-2xl w-full border border-border rounded-xl p-6 bg-secondary">
          <h1 className="text-xl font-semibold mb-3">Clerk setup required</h1>
          <p className="text-sm text-foreground mb-3">
            Add your Clerk publishable key to <code>shift/.env</code> and
            restart the dev server.
          </p>
          <pre className="text-xs bg-primary border border-border rounded-lg p-3 overflow-auto">
{`VITE_CLERK_PUBLISHABLE_KEY=pk_test_xxxxx
VITE_API_URL=http://localhost:4000/api
VITE_API_SOCKET_URL=http://localhost:4000`}
          </pre>
        </div>
      </div>
    );
  }

  const content = (
    <ThemeProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
    >
      <QueryProvider>
        {!isMarketingPreview && <ClerkTokenSync />}
        {children}
        <ToastHost />
      </QueryProvider>
    </ThemeProvider>
  );

  if (isMarketingPreview) return content;

  return (
    <ClerkProvider
      publishableKey={clerkPublishableKey}
      afterSignOutUrl="/"
      signInFallbackRedirectUrl="/dashboard/home"
      signUpFallbackRedirectUrl="/dashboard/home"
    >
      {content}
    </ClerkProvider>
  );
}

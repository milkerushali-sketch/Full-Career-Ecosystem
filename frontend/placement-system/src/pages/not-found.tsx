import { Link } from 'wouter';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/lib/auth';
import { ArrowLeft, SearchX } from 'lucide-react';

export default function NotFound() {
  const { user } = useAuth();
  const returnPath = user ? `/${user.role}/dashboard` : '/';

  return (
    <div className="flex min-h-screen w-full items-center justify-center bg-background p-4 text-foreground">
      <Card className="w-full max-w-lg">
        <CardHeader>
          <div className="mb-2 flex items-center gap-3 text-primary">
            <SearchX className="h-8 w-8" aria-hidden="true" />
            <CardTitle>Page not found</CardTitle>
          </div>
          <CardDescription>
            This PlacePro page does not exist or may have moved.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild>
            <Link href={returnPath}>
              <ArrowLeft className="mr-2 h-4 w-4" aria-hidden="true" />
              {user ? 'Return to dashboard' : 'Return to sign in'}
            </Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

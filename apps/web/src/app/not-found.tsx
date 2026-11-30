import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { strings } from "@/lib/strings";

export default function NotFound() {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center p-4">
      <Card className="w-full max-w-md border border-border">
        <CardHeader className="text-center">
          <CardTitle>{strings.notFound.title}</CardTitle>
        </CardHeader>
        <CardContent className="text-center space-y-4">
          <p className="text-muted-foreground">{strings.notFound.description}</p>
          <Button asChild>
            <a href="/inbox">{strings.notFound.goToInbox}</a>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

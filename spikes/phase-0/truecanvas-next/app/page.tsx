"use client";
import { Button, Card, Text } from '@gravity-ui/uikit';

export default function HomePage() {
  return (
    <main style={{ padding: 24 }}>
      <Card view="outlined" style={{ padding: 24 }}>
        <Text variant="header-1">Truecanvas Next.js Gravity Sandbox</Text>
        <Button view="action" size="m">
          Primary Action
        </Button>
      </Card>
    </main>
  );
}

import { Button, Card, Text } from '@gravity-ui/uikit';

export function App() {
  return (
    <Card view="outlined" style={{ padding: 24 }}>
      <Text variant="header-1">Truecanvas Vite Gravity Sandbox</Text>
      <Button view="action" size="m">
        Primary Action
      </Button>
    </Card>
  );
}

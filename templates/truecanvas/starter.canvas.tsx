'use client';

import { Canvas, Frame } from 'truecanvas';
import { Button, Card, Text, ThemeProvider } from '@example/ui';
import { GravityCanvasProvider } from '@pixelinfinito/gravity-ui-compliance-truecanvas/provider';

export default function StarterCanvas() {
  return (
    <Canvas>
      <Frame name="Light Preview" x={0} y={0} width={480} theme="light">
        <GravityCanvasProvider ThemeProvider={ThemeProvider} scoped>
          <Card view="outlined">
            <Text variant="header-1">Starter Canvas (Light)</Text>
            <Button view="action" size="m">
              Primary Action
            </Button>
          </Card>
        </GravityCanvasProvider>
      </Frame>
      <Frame name="Dark Preview" x={520} y={0} width={480} theme="dark">
        <GravityCanvasProvider ThemeProvider={ThemeProvider} scoped>
          <Card view="outlined">
            <Text variant="header-1">Starter Canvas (Dark)</Text>
            <Button view="action" size="m">
              Primary Action
            </Button>
          </Card>
        </GravityCanvasProvider>
      </Frame>
    </Canvas>
  );
}

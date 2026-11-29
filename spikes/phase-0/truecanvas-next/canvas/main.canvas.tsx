"use client";
import { Canvas, Frame } from "truecanvas";
import { Button, Card, Text } from "@gravity-ui/uikit";

export default function MainCanvas() {
  return (
    <Canvas>
      <Frame name="Light Frame" x={0} y={0} width={480} theme="light">
        <Card view="outlined">
          <Text variant="header-1">Gravity UI Light (Root Layout Provider)</Text>
          <Button view="action" size="m">
            Action Button
          </Button>
        </Card>
      </Frame>
      <Frame name="Dark Frame" x={520} y={0} width={480} theme="dark">
        <Card view="outlined">
          <Text variant="header-1">Gravity UI Dark (Root Layout Provider)</Text>
          <Button view="action" size="m">
            Action Button
          </Button>
        </Card>
      </Frame>
    </Canvas>
  );
}

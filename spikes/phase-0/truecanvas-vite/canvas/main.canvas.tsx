"use client";
import { Canvas, Frame } from "truecanvas";
import { Button, Card, Text } from "@gravity-ui/uikit";
import { GravityCanvasProvider } from "../src/GravityCanvasProvider";

export default function MainCanvas() {
  return (
    <Canvas>
      <Frame name="Light Frame" x={0} y={0} width={480} theme="light">
        <GravityCanvasProvider>
          <Card view="outlined">
            <Text variant="header-1">Gravity UI Light</Text>
            <Button view="action" size="m">
              Action Button
            </Button>
          </Card>
        </GravityCanvasProvider>
      </Frame>
      <Frame name="Dark Frame" x={520} y={0} width={480} theme="dark">
        <GravityCanvasProvider>
          <Card view="outlined">
            <Text variant="header-1">Gravity UI Dark</Text>
            <Button view="action" size="m">
              Action Button
            </Button>
          </Card>
        </GravityCanvasProvider>
      </Frame>
    </Canvas>
  );
}

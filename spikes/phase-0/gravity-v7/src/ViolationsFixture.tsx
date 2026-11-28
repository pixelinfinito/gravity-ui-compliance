import {Button, Card} from '@gravity-ui/uikit';
import {Popover} from '@gravity-ui/uikit/legacy';
import {globalLogger} from '@gravity-ui/markdown-editor';

export function ViolationsFixture() {
    globalLogger.log('deprecated logger');
    return (
        <div>
            <Button view="invalid-view" nonExistentProp="bad">
                Broken Button
            </Button>
            <Card nonExistentCardProp="bad">Broken Card</Card>
            <Popover content="legacy">
                <span>Trigger</span>
            </Popover>
            <img src="missing-alt.png" />
        </div>
    );
}

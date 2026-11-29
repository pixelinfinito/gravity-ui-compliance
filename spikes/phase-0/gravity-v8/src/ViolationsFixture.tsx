import {Button, Card, sp} from '@gravity-ui/uikit';
import {DropdownMenu, Table} from '@gravity-ui/uikit/legacy';
import {CopyButton} from '@gravity-ui/dynamic-forms/deprecated';
import {migrateChartDataV1} from '@gravity-ui/charts/migration/v1';

export function ViolationsFixture() {
    const cls = sp({m: 2});
    const migrated = typeof migrateChartDataV1;
    return (
        <div className={cls} data-migrated={migrated}>
            <Button view="invalid-view" nonExistentProp="bad">
                Broken Button
            </Button>
            <Card nonExistentCardProp="bad">Broken Card</Card>
            <Table data={[]} columns={[]} />
            <DropdownMenu items={[]} />
            <CopyButton value="copy" />
            <img src="missing-alt.png" />
        </div>
    );
}

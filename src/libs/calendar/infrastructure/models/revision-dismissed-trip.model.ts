import {
    Column,
    CreateDateColumn,
    Entity,
    Index,
    JoinColumn,
    ManyToOne,
    PrimaryGeneratedColumn,
    UpdateDateColumn,
    type Relation,
} from 'typeorm';
import { TripModel } from '../../../trip/infrastructure/models/trip.model.js';
import { CalendarModel } from './calendar.model.js';

/** 改正の入力で、前のダイヤの列車に相手が要らないと印をつけたもの。新しいダイヤごとに 1 列車 1 行。 */
@Entity({
    name: 'revision_dismissed_trips',
})
@Index(['calendarId', 'tripId'], { unique: true })
@Index(['tripId'])
export class RevisionDismissedTripModel {
    @PrimaryGeneratedColumn('uuid')
    id!: string;

    @Column('uuid')
    calendarId!: string;

    @Column('uuid')
    tripId!: string;

    @CreateDateColumn({ type: 'timestamptz', precision: 3 })
    createdAt!: Date;

    @UpdateDateColumn({ type: 'timestamptz', precision: 3 })
    updatedAt!: Date;

    @ManyToOne(() => CalendarModel, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'calendar_id' })
    readonly calendar?: Relation<CalendarModel>;

    @ManyToOne(() => TripModel, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'trip_id' })
    readonly trip?: Relation<TripModel>;
}

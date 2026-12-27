import { useTranslation } from 'react-i18next';
import Button from '../Button/Button';
import { bottomBar, nextButton, previousButton } from './stepper.css';

export interface StepperProps {
  step?: number;
  /**
   * When a step changes ('previous' or 'next')
   */
  onChange: (change: 'next' | 'previous') => void;
  disabledPreviousButton?: boolean;
  disabledSaveButton?: boolean;
}

const Stepper = ({
  onChange,
  step,
  disabledSaveButton,
  disabledPreviousButton,
}: StepperProps) => {
  const { t: g } = useTranslation('genericComponents');

  return (
    <div className={bottomBar}>
      <div className={previousButton}>
        {step !== 0 && (
          <Button
            disabled={disabledPreviousButton}
            label={g('Previous')}
            onClick={() => onChange('previous')}
          />
        )}
      </div>
      <div className={nextButton}>
        <Button
          id="stepperNextButton"
          label={g('NextStep')}
          type="primary"
          disabled={disabledSaveButton}
          onClick={() => onChange('next')}
        />
      </div>
    </div>
  );
};
export default Stepper;

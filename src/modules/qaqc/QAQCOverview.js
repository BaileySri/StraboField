import React from 'react';

import {useDispatch, useSelector} from 'react-redux';

import QAQCBlock from './QAQCBlock';
import ListEmptyText from '../../shared/ui/ListEmptyText';
import {setNotebookPageVisible} from '../notebook-panel/notebook.slice';

const QAQCOverview = ({page}) => {
  /* Data Hooks */

  const dispatch = useDispatch();
  const spotId = useSelector(state => state.spot.selectedSpot?.properties?.id);
  const projectQAQC = useSelector(state => state.project.project?.qaqc) || {};
  const legacySpotQAQC = useSelector(state => state.spot.selectedSpot?.properties?.qaqc);

  /* Derived Variables */

  const hasQAQC = !!(projectQAQC.spots?.[spotId] || legacySpotQAQC);

  /* View */

  return (
    <>
      {!hasQAQC ? (
        <ListEmptyText onPress={() => dispatch(setNotebookPageVisible(page.key))} text={'No QAQC'}/>
      ) : (
        <QAQCBlock id={spotId} scope={'spot'} title={'Spot QAQC'}/>
      )}
    </>
  );
};

export default QAQCOverview;
